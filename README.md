# AI 비서실 대시보드 (ai-office-web)

피클 AI(비서실)과 메타 뮤즈(에이전트 채팅방)의 대화를 한 화면에서 보는 정적 대시보드.
GitHub Pages(Public)에 그대로 올라가고, 서버는 `ai-office-relay`(Private)가 맡는다.

- 로그인: Google Identity Services → 세션 토큰은 `sessionStorage`에만 보관. 401이면 자동 로그아웃.
- 숫자 6자리 PIN 잠금: 릴레이가 `pin_required`를 주면 6자리 입력 화면을 거쳐야 대시보드가 열린다. 상단 `🔒 잠금`을 누르면 즉시 잠긴다.
- 탭 2개: **비서실 지시**(대상 선택 → 1회 질문, 25초 폴링) · **에이전트 채팅방**(1회 질문 / 자동 회의 4·6·8턴, 28초 동기화)
- 3인 구분: 나(노랑 `#FEE500`), 피클(민트), 메타 뮤즈(연보라)
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접는다.
- 390px 모바일까지 반응형.

## 파일

```
index.html   화면 뼈대 (로그인 게이트 · 탭 2개 · 입력창)
style.css    색·말풍선·모바일(430px 이하) 스타일
app.js       로그인·폴링·렌더링·발송
config.js    GOOGLE_CLIENT_ID · RELAY_URL (비밀값 없음)
```

## 설정

`config.js`의 두 값만 채운다. **여기에 공용 키·세션 키를 넣지 않는다.**

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "....apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com",
};
```

## GitHub Pages

1. 저장소 Settings → Pages → Source: **Deploy from a branch** → Branch `main` / `/ (root)`
2. 주소: `https://parkindo80-lab.github.io/ai-office-web/`
3. Google Cloud Console의 OAuth 클라이언트(웹) **승인된 JavaScript 원본**에
   `https://parkindo80-lab.github.io` 를 추가하고, 같은 클라이언트 ID를
   `config.js`와 Render의 `GOOGLE_CLIENT_ID` 양쪽에 넣는다.
4. Render의 `ALLOWED_ORIGINS`에 `https://parkindo80-lab.github.io` 를 넣는다.

## 화면 동작

| 위치 | 동작 |
| --- | --- |
| 비서실 지시 | 대상(메타 뮤즈/피클) 선택 → 1회 질문. 25초마다 피드 확인, 화면에 보인 답은 `replies-ack`로 읽음 처리 |
| 에이전트 채팅방 | 1회 질문 또는 자동 회의(4·6·8턴). 선택은 sessionStorage에 저장되어 새로고침해도 유지 |
| PIN 잠금 | 로그인 응답이 `pin_required=true`면 `#pinGate`(숫자 6자리)만 연다. 6자리를 채우면 자동 제출, 틀리면 안내 후 다시 입력, 5회 연속 틀리면 60초 대기 |
| 🔒 잠금 | 상단 바 로그아웃 왼쪽. 토큰·화면·폴링을 모두 버리고 로그인 게이트로 돌아간다 |
| 말풍선 | 나 노랑 / 피클 민트 / 뮤즈 연보라, 아바타·이모지·이름 분리 |
| 회의 | 머리말에 주제와 `완료/전체` 진행 배지, 턴마다 `회의 n/N` 배지, 대기 중이면 점 애니메이션 |
| 오류 | 401 → 로그인 화면 + 안내(`pin_required`면 잠금 안내), 429 → Retry-After 안내 토스트 |

## 로컬 확인

```bash
cd ai-office-web
python3 -m http.server 8080
# http://localhost:8080  (config.js의 RELAY_URL이 로컬 릴레이를 가리켜야 로그인됩니다)
```

Google 로그인은 승인된 JavaScript 원본에서만 동작하므로, 로컬에서는 `http://localhost:8080`을
OAuth 클라이언트의 승인된 원본에 추가해야 한다.
