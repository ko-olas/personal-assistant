package io.github.koolas.assistant;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // super.onCreate()가 플러그인을 모두 불러오므로 그 전에 등록해야 합니다.
        registerPlugin(GoogleAuthPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
