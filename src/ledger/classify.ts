/** 가계부 항목 이름 → 분류 자동 판단. 인터넷 전송 없이 기기 안에서만 계산합니다. */

export const EXPENSE_CATEGORIES = [
  '식비', '카페·간식', '교통', '주거·공과금', '통신·구독', '쇼핑', '생활용품',
  '의료·건강', '문화·여가', '교육', '경조사·선물', '보험·금융', '기타',
];
export const INCOME_CATEGORIES = ['급여', '부수입', '기타수입'];

export const isIncome = (category: string) => INCOME_CATEGORIES.includes(category);

/** 한 글자 낱말은 띄어쓰기로 떨어져 있을 때만 인정합니다 ('책' ≠ '산책'). */
const KEYWORDS: Record<string, string> = {
  식비:
    '밥 술 회 식사 아침 점심 저녁 외식 회식 배달 배민 배달의민족 쿠팡이츠 요기요 식당 김밥 국밥 비빔밥 볶음밥 치킨 피자 햄버거 버거킹 맥도날드 롯데리아 맘스터치 분식 떡볶이 라면 국수 냉면 짜장 짬뽕 중국집 초밥 돈까스 삼겹살 고기 갈비 족발 보쌈 찌개 도시락 샐러드 샌드위치 맥주 소주 술값 술집 이자카야 안주 편의점 gs25 cu 세븐일레븐 이마트24 마트 이마트 홈플러스 롯데마트 코스트코 장보기 식료품 반찬 과일 야채 채소 정육점 마켓컬리 컬리 우유 계란 생수',
  '카페·간식':
    '빵 커피 카페 스타벅스 스벅 투썸 이디야 메가커피 컴포즈 빽다방 할리스 폴바셋 아메리카노 라떼 음료 디저트 케이크 케익 도넛 베이커리 파리바게뜨 뚜레쥬르 빵집 간식 과자 아이스크림 배스킨라빈스 빙수 초콜릿 버블티 공차',
  교통:
    '택시 카카오t 버스 지하철 교통비 교통카드 티머니 기차 ktx srt 고속버스 시외버스 항공권 비행기 주유 주유소 주유비 기름값 휘발유 경유 충전소 전기차충전 주차 주차비 주차장 톨게이트 통행료 하이패스 세차 렌트카 쏘카 대리운전 대리비 자동차수리 정비소 타이어 엔진오일 따릉이 킥보드',
  '주거·공과금':
    '월세 전세 관리비 전기세 전기요금 수도세 수도요금 가스비 가스요금 도시가스 난방비 공과금 이사 부동산 중개수수료 세금 재산세 주민세 자동차세 과태료 정수기렌탈',
  '통신·구독':
    '통신비 휴대폰요금 핸드폰요금 폰요금 전화요금 인터넷요금 인터넷비 skt kt lgu+ 알뜰폰 구독 넷플릭스 유튜브프리미엄 유튜브 디즈니플러스 티빙 웨이브 왓챠 멜론 스포티파이 지니뮤직 쿠팡와우 와우멤버십 네이버플러스 아이클라우드 구글원 chatgpt 챗gpt 클로드 claude',
  쇼핑:
    '옷 쇼핑 쿠팡 네이버쇼핑 11번가 지마켓 옥션 알리익스프레스 알리 테무 무신사 지그재그 에이블리 유니클로 자라 신발 운동화 구두 가방 바지 셔츠 자켓 패딩 코트 양말 속옷 화장품 올리브영 향수 악세사리 시계 전자제품 노트북 키보드 마우스 이어폰 에어팟 휴대폰케이스 백화점 아울렛',
  생활용품:
    '다이소 휴지 화장지 물티슈 세제 섬유유연제 샴푸 린스 바디워시 치약 칫솔 비누 수건 쓰레기봉투 건전지 전구 주방용품 청소용품 생활용품 가구 이케아 침구 이불 베개 세탁소 빨래방 드라이클리닝 사료 고양이모래',
  '의료·건강':
    '약 병원 약국 약값 감기약 진료 치과 안과 내과 외과 피부과 정형외과 이비인후과 한의원 건강검진 검진 예방접종 주사 수술 입원 영양제 비타민 홍삼 헬스 헬스장 필라테스 요가 pt 수영장 안경 렌즈 미용실 이발 헤어컷 머리자르기 염색 파마 네일 마사지',
  '문화·여가':
    '영화 cgv 메가박스 롯데시네마 공연 콘서트 뮤지컬 연극 전시 전시회 박물관 미술관 티켓 여행 숙소 호텔 펜션 에어비앤비 야놀자 여기어때 게임 스팀 닌텐도 노래방 볼링 당구 골프 캠핑 등산 낚시 야구장 놀이공원 에버랜드 롯데월드 pc방 피시방 만화 취미 로또 복권',
  교육:
    '책 도서 서적 교보문고 알라딘 yes24 예스24 학원 학원비 강의 인강 수강료 과외 등록금 학비 교재 문제집 시험 응시료 자격증 토익 문구 학용품 유치원 어린이집',
  '경조사·선물':
    '축의금 조의금 부의금 경조사 결혼식 장례식 돌잔치 선물 생일선물 꽃다발 꽃집 세뱃돈 부모님용돈 엄마용돈 아빠용돈 기부 후원 헌금 모임회비 회비',
  '보험·금융':
    '보험 보험료 자동차보험 실비보험 건강보험 국민연금 대출 대출이자 대출상환 이자납부 카드연회비 연회비 수수료 적금 예금 저축 청약 주식 펀드 투자',
  급여: '월급 급여 상여금 보너스 성과급 주급 알바비',
  부수입: '부업 부수입 중고판매 당근판매 판매수입 배당금 배당 예금이자 이자수입 캐시백 앱테크 강의료',
  기타수입: '용돈 환급 환불 연말정산환급 지원금 보조금 정산받음 당첨금 입금',
};

const BUILTIN: [string, string][] = Object.entries(KEYWORDS).flatMap(([category, words]) =>
  words.split(' ').map((w): [string, string] => [w, category]),
);

/** 비교용: 소문자 + 공백 제거 */
export const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, '');

/**
 * 1) 내가 고쳐 준 적 있는 항목이면 그 분류
 * 2) 아니면 가장 길게 일치하는 낱말의 분류 (길이가 같으면 내가 가르친 쪽 우선)
 * 3) 모르겠으면 '기타'
 */
export function classify(item: string, learned: Record<string, string> = {}): string {
  const n = normalize(item);
  if (!n) return '기타';
  if (Object.hasOwn(learned, n)) return learned[n];
  const tokens = item.toLowerCase().trim().split(/\s+/);
  const hit = (w: string) => (w.length === 1 ? tokens.includes(w) : n.includes(w));

  let best = '';
  let category = '기타';
  for (const [w, c] of [...Object.entries(learned), ...BUILTIN]) {
    if (w.length > best.length && hit(w)) {
      best = w;
      category = c;
    }
  }
  return category;
}

/** '4,500' '4500원' '3만' '1.5만' '3만5천' '1만2500' → 숫자. 금액이 아니면 null */
export function parseAmount(text: string): number | null {
  const s = text.replace(/[,\s₩]/g, '').replace(/원$/, '');
  const m = s.match(/^(?:(\d+(?:\.\d+)?)만)?(?:(\d+(?:\.\d+)?)천)?(\d+)?$/);
  if (!s || !m) return null;
  const v = Math.round(Number(m[1] ?? 0) * 10_000 + Number(m[2] ?? 0) * 1_000 + Number(m[3] ?? 0));
  return v > 0 ? v : null;
}

/** 시트 칸의 값 → 금액. '4천원'처럼 직접 적은 것도 읽고, 못 읽거나 0 이하면 null */
export function readMoney(v: unknown): number | null {
  if (typeof v === 'number') return v > 0 ? v : null;
  const s = String(v ?? '').trim();
  return parseAmount(s) ?? (/^\d+\.\d+$/.test(s) && Number(s) > 0 ? Number(s) : null);
}

/** '커피 4500'처럼 항목 칸에 한꺼번에 쓴 경우 나누기 */
export function splitLine(line: string): { item: string; amount: number } | null {
  const m = line.trim().match(/^(.+?)\s+([\d,.만천]+원?)$/);
  const amount = m && parseAmount(m[2]);
  return m && amount ? { item: m[1].trim(), amount } : null;
}
