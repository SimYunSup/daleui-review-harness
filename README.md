# DaleUI 리뷰 하네스

[DaleUI](https://github.com/DaleStudy/daleui)의 컴포넌트를 테스트하고, [문서 사이트](https://github.com/DaleStudy/daleui.com)의 PR에서 한국어 교정이 필요한 대목을 찾습니다.

## 동작 방식

![컴포넌트 탐색, 코드 PR 검증, 문서 PR 교정의 실행 조건과 결과 저장 경로](docs/workflow.svg)

`DALEUI_PR_MODE`의 기본값은 `off`입니다. `read`로 설정하면 PR을 검토하되 GitHub에는 쓰지 않습니다. `comment`에서도 문서 교정안은 로컬에만 기록합니다. 문서 교정 결과는 상태 디렉터리의 `docs/review.sqlite`에서 확인할 수 있습니다.

문서 교정은 [humanizer-ko](https://github.com/rkttu/humanizer-ko)의 절차를 따릅니다. 국내 디자인 시스템 문서는 용례를 참고하는 데 쓰며, DaleUI의 API와 동작을 판단하는 근거로 쓰지 않습니다.
