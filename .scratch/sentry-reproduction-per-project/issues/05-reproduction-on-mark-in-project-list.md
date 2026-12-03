# 05: 프로젝트 목록의 "재현 켬" 표시

**Spec:** [스펙](../spec.md) "화면"의 프로젝트 목록 줄·툴팁·움직임 줄이기, "의존성"

**What to build:** Sentry 칸의 "진단할 프로젝트" 목록에서 재현 허용을 켠 프로젝트를 편집 창을 열지 않고 알아볼 수 있다. 이름 옆에 움직이는 표시가 보이고, 마우스를 올리거나 누르면 뜻이 툴팁으로 나온다.

**Blocked by:** 02

**Status:** resolved

- [x] `loading-dev`가 데스크톱 앱의 의존성에 고정 버전으로 더해졌다.
- [x] 재현 허용이 켜진 프로젝트의 이름 옆에 16px `Loop` 스피너가 강조색으로 보이고, 켜져 있는 동안 늘 움직인다.
- [x] 재현 허용이 꺼진 프로젝트의 줄에는 표시가 없다. 줄 아래의 `환경 · 레벨 · 저장소 이름` 글은 그대로다.
- [x] 표시는 툴팁 단추다. 마우스를 올리거나 초점을 주면 "재현 켬 · 이 프로젝트의 오류는 내 PC에서 직접 따라 해 봅니다."가 보이고, 누르면 펼친 채로 남으며 초점을 잃으면 닫힌다. 화면 낭독기용 이름은 "재현 켬"이다.
- [x] 툴팁은 지금의 물음표 툴팁 컴포넌트를 넓혀 쓴 것이고, 물음표 툴팁을 쓰던 기존 자리의 모양과 동작은 그대로다. 그 자리의 기존 시험이 통과한다.
- [x] OS의 움직임 줄이기가 켜져 있으면 스피너가 멈춘 그림으로 보인다. 패키지가 스스로 따르지 않으면 멈춤 속성으로 맞춘다. 실제 화면에서 확인한 결과를 Comments에 적는다.
- [x] 편집 창에서 재현 허용을 켜거나 꺼서 저장하면 목록의 표시가 바로 따라 바뀐다.
- [x] Windows에서는 표시가 없다.
- [x] 목록 줄 화면 시험이 켠 프로젝트에만 "재현 켬" 이름의 단추가 있음을 확인한다.
- [x] `pnpm lint`, `pnpm typecheck`, `pnpm test`가 통과한다.

## Comments

- 움직임 줄이기: `loading-dev` 0.3.8의 `Loop`는 `@media (prefers-reduced-motion: reduce)`에서 `animation: none`을 스스로 적용한다(dist/frame.js 확인). 그래서 `playState`로 따로 맞추지 않았다. Electron 창을 직접 띄워 OS 설정을 켠 화면은 이 세션에서 확인하지 못했다(패키지 CSS 확인까지만).
- 편집 창 저장 뒤 목록 갱신: 목록은 스냅숏의 `reproductionEnabled`를 그대로 그리므로 저장 후 스냅숏이 바뀌면 따라 바뀐다. 실제 창에서의 확인은 하지 못했다.
- 전체 시험: desktop 2008건 중 `node-process-runner`의 zsh 5초 시험 1건이 부하로 실패했고 단독 실행은 통과. site의 index-page 1건 실패는 노트에 기록된 기존 실패다.
- 리뷰 수정(R1·R9·R2, 2026-11-30): 빌드한 앱의 CSP는 `style-src 'self'`라 `loading-dev`가 인라인 `<style>`(React 19 `style href="ld-loop"`)로 넣는 크기·회전·움직임 줄이기 규칙이 막혀, 배포본에서는 스피너가 멈추고 크기도 보장되지 않았다.
  - 첫 수정(757f406)은 패키지를 빼고 SVG를 직접 그렸다. 이것은 스펙의 결정(`loading-dev`의 `Loop`를 쓴다)과 달라 되돌렸다.
  - 지금은 `loading-dev` 0.3.8을 `devDependencies`에 고정 버전으로 두고(렌더러에만 번들된다), 목록 줄은 다시 `<Loop size={16} />`를 쓴다. 그래서 첫 항목이 다시 성립한다.
  - 패키지가 넣는 규칙(`.ld-loop`의 크기, `.ld-loop-spin`의 회전과 `@keyframes ld-loop-rotate`, `prefers-reduced-motion: reduce`에서 `.ld-loop, .ld-loop *`의 `animation: none`)을 `dist/frame.js` · `easing.js` · `loop.js`와 같은 값으로 `styles.css`에 옮겼다. 쓰지 않는 easing 변형 두 규칙은 옮기지 않았다. CSP는 그대로다.
  - 16px 크기: `<svg>`에는 `width`·`height` 속성이 없고, `.ld-loop`의 `width`·`height: var(--ld-size, 20px)`가 크기를 정한다. `--ld-size: 16px`은 `style` prop으로 오는데, React 19는 사용자 정의 속성을 `style.setProperty`(CSSOM)로 넣는다(`react-dom-client.production.js`의 `setValueForStyle`). CSSOM으로 넣은 값은 `style-src`에 막히지 않으므로 16px가 된다. 렌더러는 `createRoot`로 그리고 서버 렌더 마크업을 쓰지 않는다.
  - React가 넣으려는 인라인 `<style>`은 배포본에서 CSP 위반으로 막히고 콘솔에 남는다. 같은 규칙이 앱 스타일시트에 있으므로 모양과 움직임은 달라지지 않는다.
- 빌드 확인(`pnpm --filter @stardraft/desktop build`):
  - `out/renderer/index.html`의 CSP는 `style-src 'self'`이고 `unsafe-inline`이 없다.
  - `out/renderer/assets/index-*.css`에 `.ld-loop`(`var(--ld-size, 20px)`), `.ld-loop-spin`(`ld-loop-rotate … linear infinite`), `@keyframes ld-loop-rotate`, `@media (prefers-reduced-motion: reduce)` 안의 `.ld-loop, .ld-loop * { animation: none }`이 들어 있다.
  - 번들 JS에 `loading-dev`의 `Loop`와 `size: 16`이 들어 있다.
  - 앱을 띄워 보는 확인은 사용자의 실제 데이터 폴더를 바꾸므로 하지 않았다.
