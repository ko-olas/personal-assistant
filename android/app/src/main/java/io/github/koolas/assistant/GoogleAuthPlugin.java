package io.github.koolas.assistant;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Task;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * 구글 접근 토큰(약 1시간짜리)을 받아 화면(웹) 쪽에 넘겨줍니다.
 *
 * - 서버용 장기 토큰은 요청하지 않습니다.
 * - 토큰과 구글이 준 예외를 로그나 디스크에 남기지 않습니다. reject에 예외 객체도 넘기지 않습니다.
 * - 아래 상태 값은 모두 메인 스레드에서만 읽고 씁니다.
 */
@CapacitorPlugin(name = "GoogleAuth")
public class GoogleAuthPlugin extends Plugin {

    private static final String CANCELED = "CANCELED";
    private static final String NETWORK = "NETWORK";
    private static final String CONFIG = "CONFIG";
    private static final String UNKNOWN = "UNKNOWN";

    /** 구글 쪽 응답을 기다리는 최대 시간. 허용 화면에서 사용자가 고르는 시간은 포함하지 않습니다. */
    private static final long RESPONSE_TIMEOUT_MS = 30_000;

    /** 앱 화면으로 돌아왔는데도 허용 결과가 오지 않을 때 닫힌 것으로 볼 때까지의 시간 */
    private static final long LOST_RESULT_MS = 3_000;

    private final Handler main = new Handler(Looper.getMainLooper());

    /** 아직 답하지 않은 요청 전부 */
    private final Set<Request> active = new HashSet<>();

    /** 허용 화면을 띄운 요청. 화면은 한 번에 하나만 띄웁니다. */
    private Request consentOwner;

    /** 허용 화면이 이미 떠 있어 그 결과를 함께 기다리는 요청 */
    private final List<Request> waitingForConsent = new ArrayList<>();

    /** 앱이 뒤로 가 있어 허용 화면을 띄우지 못한 요청. 앱으로 돌아오면 다시 시도합니다. */
    private final List<Request> waitingForResume = new ArrayList<>();

    private ActivityResultLauncher<IntentSenderRequest> consentLauncher;
    private boolean resumed = false;
    private boolean destroyed = false;

    /** 화면 쪽에서 온 요청 하나. 답은 한 번만 보냅니다. */
    private static final class Request {

        final PluginCall call;
        final Set<String> scopes;
        final boolean interactive;
        /** 이미 허용된 상태여도 계정 선택 화면을 띄울지 */
        final boolean selectAccount;
        Runnable timeout;

        Request(PluginCall call, Set<String> scopes, boolean interactive, boolean selectAccount) {
            this.call = call;
            this.scopes = scopes;
            this.interactive = interactive;
            this.selectAccount = selectAccount;
        }
    }

    @Override
    public void load() {
        // 액티비티가 시작되기 전에 등록해야 하므로 load()에서 합니다.
        consentLauncher = bridge.registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            this::onConsentResult
        );
    }

    @PluginMethod
    public void authorize(PluginCall call) {
        Set<String> scopes = new HashSet<>();
        JSArray input = call.getArray("scopes");
        if (input != null) {
            for (int i = 0; i < input.length(); i++) {
                Object scope = input.opt(i);
                if (scope instanceof String && !((String) scope).trim().isEmpty()) {
                    scopes.add(((String) scope).trim());
                }
            }
        }
        if (scopes.isEmpty()) {
            call.reject("요청할 구글 권한이 비어 있어요.", UNKNOWN);
            return;
        }
        boolean interactive = Boolean.TRUE.equals(call.getBoolean("interactive", false));
        // 화면을 띄우지 않는 요청에서는 계정을 고를 수 없으므로 무시합니다.
        boolean selectAccount = interactive && Boolean.TRUE.equals(call.getBoolean("selectAccount", false));
        Request request = new Request(call, scopes, interactive, selectAccount);
        main.post(() -> {
            if (begin(request)) {
                requestToken(request);
            }
        });
    }

    @PluginMethod
    public void clearToken(PluginCall call) {
        String token = call.getString("token");
        if (token == null || token.isEmpty()) {
            call.reject("지울 토큰이 비어 있어요.", UNKNOWN);
            return;
        }
        Request request = new Request(call, new HashSet<>(), false, false);
        main.post(() -> {
            if (!begin(request)) {
                return;
            }
            startTimeout(request);
            try {
                client()
                    .clearToken(ClearTokenRequest.builder().setToken(token).build())
                    .addOnCompleteListener(task -> {
                        if (task.isSuccessful()) {
                            if (finish(request)) {
                                request.call.resolve();
                            }
                        } else {
                            fail(request, task.getException());
                        }
                    });
            } catch (RuntimeException ex) {
                fail(request, ex);
            }
        });
    }

    // ---- 토큰 요청 ----

    private void requestToken(Request request) {
        startTimeout(request);
        try {
            List<Scope> scopes = new ArrayList<>();
            for (String scope : request.scopes) {
                scopes.add(new Scope(scope));
            }
            AuthorizationRequest.Builder builder = AuthorizationRequest.builder().setRequestedScopes(scopes);
            if (request.selectAccount) {
                builder.setPrompt(AuthorizationRequest.Prompt.SELECT_ACCOUNT);
            }
            client()
                .authorize(builder.build())
                .addOnCompleteListener(task -> onAuthorizeComplete(request, task));
        } catch (RuntimeException ex) {
            fail(request, ex);
        }
    }

    private void onAuthorizeComplete(Request request, Task<AuthorizationResult> task) {
        if (!active.contains(request)) {
            return; // 시간 초과 등으로 이미 답했습니다.
        }
        stopTimeout(request);

        if (!task.isSuccessful()) {
            Exception error = task.getException();
            if (!request.interactive && needsUser(error)) {
                resolveNeedsConsent(request);
            } else {
                fail(request, error);
            }
            return;
        }

        AuthorizationResult result = task.getResult();
        if (result == null || !result.hasResolution()) {
            if (request.selectAccount) {
                // 선택 화면 없이 온 토큰은 예전 계정의 것일 수 있어 성공으로 알리지 않습니다.
                if (finish(request)) {
                    request.call.reject("계정 선택 화면을 열지 못했어요. Google Play 서비스를 업데이트한 뒤 다시 시도해 주세요.", UNKNOWN);
                }
                return;
            }
            succeed(request, result);
        } else if (!request.interactive) {
            resolveNeedsConsent(request);
        } else if (consentOwner != null) {
            waitingForConsent.add(request);
        } else if (!resumed) {
            // 앱이 뒤에 있을 때는 안드로이드가 화면 띄우기를 막을 수 있습니다.
            waitingForResume.add(request);
        } else {
            openConsent(request, result.getPendingIntent());
        }
    }

    // ---- 구글 허용 화면 ----

    private void openConsent(Request request, PendingIntent pendingIntent) {
        if (pendingIntent == null) {
            fail(request, null);
            return;
        }
        consentOwner = request;
        try {
            consentLauncher.launch(new IntentSenderRequest.Builder(pendingIntent.getIntentSender()).build());
        } catch (RuntimeException ex) {
            failConsent(codeOf(ex), statusOf(ex));
        }
    }

    private void onConsentResult(ActivityResult activityResult) {
        if (consentOwner == null) {
            // 허용 화면이 떠 있는 동안 앱이 종료됐다가 다시 켜진 경우입니다. 답을 기다리던 화면이 이미 없습니다.
            // 허용 자체는 구글에 남으므로 새 화면이 조용히 다시 요청하면 됩니다.
            return;
        }

        Intent data = activityResult.getData();
        boolean closed = activityResult.getResultCode() == Activity.RESULT_CANCELED;
        if (data == null && closed) {
            failConsent(CANCELED, null);
            return;
        }
        if (data != null && data.hasExtra(ActivityResultContracts.StartIntentSenderForResult.EXTRA_SEND_INTENT_EXCEPTION)) {
            failConsent(UNKNOWN, null); // 허용 화면을 여는 것 자체가 실패
            return;
        }

        AuthorizationResult result;
        try {
            result = client().getAuthorizationResultFromIntent(data);
        } catch (ApiException | RuntimeException ex) {
            failConsent(codeOf(ex), statusOf(ex));
            return;
        }

        Request owner = consentOwner;
        List<Request> others = takeConsentWaiters();
        succeed(owner, result);
        for (Request other : others) {
            if (!other.selectAccount && other.scopes.equals(owner.scopes)) {
                succeed(other, result);
            } else {
                requestToken(other); // 계정을 고르려는 요청이거나 권한이 다르면 따로 다시 확인
            }
        }
    }

    /** consentOwner가 있을 때만 부릅니다. */
    private void failConsent(String code, Integer status) {
        Request owner = consentOwner;
        List<Request> others = takeConsentWaiters();
        reject(owner, code, status);
        for (Request other : others) {
            if (owner.selectAccount || other.selectAccount) {
                requestToken(other); // 계정 고르기와 일반 연결은 취소·실패도 나눠 받지 않습니다.
            } else {
                reject(other, code, status);
            }
        }
    }

    private List<Request> takeConsentWaiters() {
        consentOwner = null;
        List<Request> others = new ArrayList<>(waitingForConsent);
        waitingForConsent.clear();
        return others;
    }

    // ---- 앱 상태 변화 ----

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        resumed = true;

        List<Request> retry = new ArrayList<>(waitingForResume);
        waitingForResume.clear();
        for (Request request : retry) {
            requestToken(request);
        }

        // 허용 결과는 원래 이 시점보다 먼저 옵니다. 끝내 오지 않으면 닫힌 것으로 보고 답합니다.
        Request owner = consentOwner;
        if (owner != null) {
            main.postDelayed(
                () -> {
                    if (resumed && consentOwner == owner) {
                        failConsent(CANCELED, null);
                    }
                },
                LOST_RESULT_MS
            );
        }
    }

    @Override
    protected void handleOnPause() {
        resumed = false;
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        resumed = false;
        consentOwner = null;
        waitingForConsent.clear();
        waitingForResume.clear();
        for (Request request : new ArrayList<>(active)) {
            reject(request, CANCELED, null);
        }
        super.handleOnDestroy();
    }

    // ---- 답 보내기 ----

    /** @return 이미 앱이 닫히는 중이라 거절했으면 false */
    private boolean begin(Request request) {
        if (destroyed) {
            request.call.reject(messageOf(CANCELED, null), CANCELED);
            return false;
        }
        active.add(request);
        return true;
    }

    /** @return 이번에 처음 끝난 요청이면 true. false면 이미 답했으므로 또 답하면 안 됩니다. */
    private boolean finish(Request request) {
        stopTimeout(request);
        return active.remove(request);
    }

    private void succeed(Request request, AuthorizationResult result) {
        String token = result == null ? null : result.getAccessToken();
        if (token == null || token.isEmpty()) {
            reject(request, UNKNOWN, null);
            return;
        }
        if (!finish(request)) {
            return;
        }
        JSArray granted = new JSArray();
        List<String> grantedScopes = result.getGrantedScopes();
        if (grantedScopes != null) {
            for (String scope : grantedScopes) {
                if (scope != null) {
                    granted.put(scope);
                }
            }
        }
        JSObject data = new JSObject();
        data.put("status", "ok");
        data.put("accessToken", token);
        data.put("grantedScopes", granted);
        request.call.resolve(data);
    }

    private void resolveNeedsConsent(Request request) {
        if (finish(request)) {
            JSObject data = new JSObject();
            data.put("status", "needsConsent");
            request.call.resolve(data);
        }
    }

    private void fail(Request request, Exception error) {
        reject(request, codeOf(error), statusOf(error));
    }

    private void reject(Request request, String code, Integer status) {
        if (finish(request)) {
            request.call.reject(messageOf(code, status), code);
        }
    }

    private void startTimeout(Request request) {
        stopTimeout(request);
        request.timeout = () -> reject(request, NETWORK, CommonStatusCodes.TIMEOUT);
        main.postDelayed(request.timeout, RESPONSE_TIMEOUT_MS);
    }

    private void stopTimeout(Request request) {
        if (request.timeout != null) {
            main.removeCallbacks(request.timeout);
            request.timeout = null;
        }
    }

    // ---- 도우미 ----

    private AuthorizationClient client() {
        // Activity를 넘기면 구글 라이브러리가 오류 해결 화면을 스스로 띄울 수 있어, 앱 전체 Context를 씁니다.
        return Identity.getAuthorizationClient(getContext().getApplicationContext());
    }

    /** 오류이지만 사용자가 계정을 고르거나 허용하면 풀리는 상태인지 */
    private static boolean needsUser(Exception error) {
        Integer status = statusOf(error);
        return (
            status != null &&
            (status == CommonStatusCodes.SIGN_IN_REQUIRED ||
                status == CommonStatusCodes.INVALID_ACCOUNT ||
                status == CommonStatusCodes.RESOLUTION_REQUIRED)
        );
    }

    private static Integer statusOf(Exception error) {
        return error instanceof ApiException ? ((ApiException) error).getStatusCode() : null;
    }

    private static String codeOf(Exception error) {
        if (!(error instanceof ApiException)) {
            return UNKNOWN;
        }
        // 등록 문제가 다른 번호로 오기도 해서 구글이 준 설명도 봅니다. 설명은 밖으로 내보내지 않습니다.
        String detail = ((ApiException) error).getStatus().getStatusMessage();
        if (
            detail != null &&
            (detail.contains("28444") || detail.contains("Developer console") || detail.contains("UNREGISTERED_ON_API_CONSOLE"))
        ) {
            return CONFIG;
        }
        switch (((ApiException) error).getStatusCode()) {
            case CommonStatusCodes.CANCELED:
                return CANCELED;
            case CommonStatusCodes.NETWORK_ERROR:
            case CommonStatusCodes.TIMEOUT:
                return NETWORK;
            case CommonStatusCodes.DEVELOPER_ERROR:
                return CONFIG;
            default:
                return UNKNOWN;
        }
    }

    private static String messageOf(String code, Integer status) {
        String message;
        switch (code) {
            case CANCELED:
                message = "구글 연결을 취소했어요.";
                break;
            case NETWORK:
                message = "구글에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.";
                break;
            case CONFIG:
                message = "구글 설정이 앱과 맞지 않아요. 구글 클라우드에 등록한 패키지 이름과 SHA-1 지문을 확인해 주세요.";
                break;
            default:
                message = "구글 연결에 실패했어요. 잠시 뒤 다시 시도해 주세요.";
        }
        return status == null ? message : message + " (구글 코드 " + status + ")";
    }
}
