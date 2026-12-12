# DaleUI 리뷰 하네스

[DaleUI](https://github.com/DaleStudy/daleui)의 컴포넌트 동작과 스킬 문서를 평가하고, [문서 사이트](https://github.com/DaleStudy/daleui.com)의 PR에서 한국어 교정이 필요한 대목을 찾습니다.

## 동작 방식

[짝 프로젝트인 화면결](https://github.com/SimYunSup/hwamyeon-gyeol)은 화면에서 반복되는 구성을 찾고, 이 하네스는 구현과 한국어 문서를 검토합니다. 두 프로젝트 모두 **관찰 → 후보 제안 → 사람의 판단 → 회귀 사례로 검증** 순서로 개선합니다. 예를 들어 링크처럼 보이는 버튼은 화면결에서 분리 기준을 정하고, 여기서는 실제 이동·키보드 동작과 설명이 맞는지 확인합니다. 화면 관찰을 곧바로 API 계약으로 간주하지 않으며 두 도구는 독립적으로 실행됩니다.

### 실행 모드와 작업 주기

![PR 모드별 작업과 대기 주기, PR 모드와 독립적으로 기본 활성화되는 24시간 스킬 회귀 평가](docs/scheduling.svg)

### 01. 컴포넌트 탐색

![DaleUI 커밋 고정부터 테스트 생성·실패 재현·증거 저장까지](docs/exploration.svg)

### 02. 코드 PR 검증

![변경 유형별 검사 선택, head와 base 비교, 중복 제거 및 게시 조건](docs/code-review.svg)

- **참고 결과 (`basis: reference`)**: DaleUI 자체 테스트, PR이 바꾼 테스트, 모델이 생성한 프로브와 이슈 재현 테스트는 결과를 기록하되 자동 게시하지 않습니다. 테스트가 없는 신규 컴포넌트는 생성한 프로브를 head에서 실행합니다.
- **게시 가능 근거 (`basis: harness`)**: 컴포넌트 동작은 하네스 저장소의 `cases/<컴포넌트>/<이름>.test.tsx`에 검토를 거쳐 등록한 테스트만 사용합니다. 이 검사는 PR의 Vitest 설정·setup 파일 대신 하네스 설정을 사용합니다. 의존성·빌드 도구 설정이 바뀐 PR에서는 등록 검사도 참고 결과로 남깁니다. 문서 링크와 패키지 계약 검사는 별도로 판정합니다.
- 기존 컴포넌트는 동일한 검사에서 merge-base가 통과하고 head에서 **같은 실패가 두 번** 반복되어야 게시 후보입니다. 신규 컴포넌트의 등록 검사는 head에서 계약 위반만 판정하며 회귀라고 부르지 않습니다. 실패가 달라지거나 실행이 깨지면 게시하지 않습니다.

게시 정책을 바꾸기 전에는 정상 PR과 실제 결함 PR의 고정 head/base를 게시 없이 재검증하고, 후보 누락·오탐과 모델 호출 수·실행 시간을 비교합니다. 동일한 게시 마커로 거를 수 있는 중복은 모델을 다시 호출하지 않습니다.

### 03. 문서 PR 교정

![한국어 본문 선별, 원문 대조, 교정안 저장과 평가](docs/docs-review.svg)

### 04. 스킬 회귀 평가

최신 DaleUI 커밋을 고정한 뒤 한국어 사례 12개를 자료 없음, `llms.txt`, `SKILL.md` 조건에서 비교합니다. 컴포넌트와 prop을 규칙으로 채점하고 사례별 원응답과 판정을 저장합니다. 기본으로 하루 한 번 실행하며 PR에 게시하지 않습니다. [실행 방법과 결과 확인](#daleui-스킬-회귀-평가)

### 05. 공통 Docker 검증

![커밋 스냅샷에서 링크·테스트·패키지 검사를 실행하는 격리 단계](docs/sandbox.svg)

## 설치와 실행

### 1. 실행 환경 준비

- **Bun 1.3.14 이상**, **Git**, **GitHub CLI (`gh`)**, **Docker**와 모델 실행기(기본 `omp` 또는 아래 외부 CLI)를 설치하고 PATH에 추가합니다.
- Docker 데몬을 시작하고 `docker info`가 성공하는지 확인합니다. Docker는 테스트에 쓰는 Bun 이미지를 내려받고, 샌드박스의 설치 단계에서 패키지 레지스트리에 접근할 수 있어야 합니다.
- `gh auth login`으로 로그인하고 `gh auth status`를 확인합니다. PR·코멘트 조회에는 읽기 권한이 필요합니다. `comment`를 사용할 계정은 `DaleStudy/daleui` PR에 코멘트를 남길 수 있어야 합니다.
- `omp`에 사용할 모델 제공자 인증을 설정합니다. 기본 모델에 접근할 수 없으면 `HARNESS_MODEL`을 접근 가능한 `omp` 모델 ID로 지정합니다.

#### 다른 AI 도구에서 문서 리뷰 사용

Bun만 있으면 다른 에이전트에서도 다음 두 명령을 호출할 수 있습니다. GitHub나 모델에 접속하지 않고 검토 기록도 변경하지 않습니다. 표준 입력과 출력은 JSON이며 오류는 표준 오류와 0이 아닌 종료 코드로 전달합니다.

```sh
echo '{"file":"Switch.mdx","patch":"+스위치를 켜 보세요."}' | bun src/docs-review.ts prompt
echo '{"file":"Switch.mdx","patch":"+스위치를 켜 보세요.","suggestions":[{"original":"스위치를 켜 보세요.","rewrite":"스위치를 켭니다.","reason":"문서 종결형을 맞춥니다.","sources":[]}]}' | bun src/docs-review.ts validate
```

`patch`는 파일 하나의 unified diff 본문입니다. `prompt`가 `null`이면 검토할 한국어 본문이 없습니다. 그 외에는 반환된 `prompt`를 도구 권한 없는 모델에 전달하고, 응답 배열을 같은 입력의 `suggestions`로 넣어 `validate`를 호출합니다. 선택 사항인 `pr`은 교정 ID 계산에 사용합니다(기본 0).

#### 서비스에서 다른 모델 실행기 사용

`HARNESS_AI_COMMAND`에 신뢰하는 실행 파일과 고정 인자를 JSON 배열로 설정합니다. 예: `export HARNESS_AI_COMMAND='["/opt/review/bin/ai","--stdin"]'`. 실행기는 임시 디렉터리에서 셸 없이 실행되며, 표준 입력으로 지침과 요청을 받고 표준 출력에 최종 답변만 써야 합니다. 진단은 표준 오류로 보냅니다. 모델은 실행기에서 지정하고 평가 기록용 `HARNESS_MODEL`도 같은 이름으로 맞춥니다. 실패 시 다른 모델로 재시도하지 않습니다.

실행기는 서비스 환경을 상속합니다. PR 본문은 신뢰할 수 없으므로 **도구 실행, 저장소 접근, 세션 저장이 꺼진 실행기**만 연결하세요. 외부 실행기의 권한은 하네스가 강제하지 않습니다. 설정을 제거하면 기존 `omp` 실행 방식으로 돌아갑니다.

### 2. 두 저장소 내려받기

같은 상위 폴더에서 다음 명령을 실행합니다. `daleui.com`은 GitHub API로 조회하므로 클론하지 않아도 됩니다.

```sh
git clone https://github.com/DaleStudy/daleui.git
git clone https://github.com/SimYunSup/daleui-review-harness.git
cd daleui-review-harness
bun install --frozen-lockfile
```

이미 DaleUI를 클론해 두었다면 다시 받을 필요는 없습니다. `DALEUI_REPO`를 그 체크아웃 경로로 지정하고, 그 저장소의 `origin`이 `DaleStudy/daleui`를 가리키는지 확인합니다.

### 3. 게시 없이 첫 실행

아래 명령은 컴포넌트를 탐색하고 코드·문서 PR을 검토하며 스킬 회귀 평가를 실행하지만 GitHub에 쓰지 않습니다.

```sh
DALEUI_PR_MODE=read bun src/service.ts
```

PowerShell:

```powershell
$env:DALEUI_PR_MODE = 'read'
bun src/service.ts
```

서비스는 포그라운드에서 실행됩니다. 시작할 때 각 작업의 실행 여부를 확인한 뒤 정해진 주기로 반복합니다. 중지하려면 `Ctrl+C`를 누릅니다. `off`는 PR 검토만 끄며 컴포넌트 탐색과 기본 스킬 평가는 계속합니다. `comment`는 검증된 코드 지적을 실제 PR에 게시합니다. 문서 교정안은 어느 모드에서도 게시하지 않습니다.

개발 중 테스트가 없는 신규 컴포넌트 경로를 실제 Docker/Vitest로 검증하려면 `DALEUI_DOCKER_SMOKE=1 bun test src/review.test.ts -t '테스트 없는 신규 컴포넌트'`를 실행합니다. 임시 저장소만 사용하며 GitHub에 쓰지 않습니다.

| 환경 변수 | 기본값 | 용도 |
| --- | --- | --- |
| `DALEUI_PR_MODE` | `off` | `off`, `read`, `comment` 중 하나 |
| `DALEUI_REPO` | 하네스 옆 `../daleui` | 검증할 DaleUI 체크아웃 |
| `DALEUI_STATE_DIR` | 하네스 안 `.harness` | 상태·증거·문서 평가를 저장할 디렉터리 |
| `HARNESS_MODEL` | `anthropic/claude-opus-5-5` | `omp`에서 사용할 모델 ID |
| `DALEUI_SKILL_EVAL` | `1` | PR 모드와 독립적으로 하루 한 번 스킬 회귀 평가 자동 실행. `0`이면 끔 |

### 4. 결과 확인

상태 디렉터리에서 탐색 결과는 `explore.sqlite`, 코드 PR 검사 결과는 `review.sqlite`, 문서 교정안은 `docs/review.sqlite`의 `evidence` 테이블에 기록됩니다. 사용자 지정 `DALEUI_STATE_DIR`를 썼다면 문서 평가 명령에도 같은 값을 설정합니다.

- 코드 리뷰 반응 조회: `bun run feedback:code <PR 번호>`
- 문서 교정안 조회·평가: `bun run feedback:docs list unrated`, `bun run feedback:docs vote <ID> <up|down> [이유]`
- 한국어 참고 자료 조회: `bun run feedback:docs refs Switch checked` 또는 `bun run feedback:docs refs 입력 오류`. 실시간 웹 검색이 아니라 검토해 둔 한국어 자료에서 주제에 맞는 설명과 원문 링크를 최대 6개 표시합니다.

문서 리뷰는 파일 경로와 추가된 본문에 맞춰 참고 자료를 고릅니다. 교정안에 인용한 자료만 `references`로 표시합니다. 예를 들어 [KRDS 토글 스위치](https://www.krds.go.kr/html/site/component/component_06_07.html)와 [TDS Switch](https://tossmini-docs.toss.im/tds-mobile/components/switch)는 상태를 설명하는 예시이고, [React 한국어 input](https://ko.react.dev/reference/react-dom/components/input)은 제어값과 초기값을 구분하는 참고 자료입니다. 인라인 코드, 영문 식별자, 수치나 마크다운 링크 대상이 바뀌는 교정은 제외합니다.

문서 교정은 [humanizer-ko](https://github.com/rkttu/humanizer-ko)의 절차를 따릅니다. 국내 디자인 시스템 문서는 용례를 참고하는 데 쓰며, DaleUI의 API와 동작을 판단하는 근거로 쓰지 않습니다.

## DaleUI 스킬 회귀 평가

```sh
bun run eval:skill HEAD
bun run eval:skill HEAD explicit-radio-five
```

같은 한국어 요청을 같은 모델로 세 번 채점합니다. 달레 UI 자료 없음(`none`), `llms.txt`만 제공(`llms`), `SKILL.md` 파일만 제공(`skill`)입니다. 자료는 `DALEUI_REPO`의 지정 커밋에서 읽으므로 작업 트리 수정은 반영되지 않습니다. 모델에 도구를 주지 않습니다. 자동 스킬 로딩이나 UI 렌더링 검사가 아니라 **주어진 문서를 활용해 올바른 컴포넌트와 prop을 고르는지** 측정하는 1턴 평가입니다.

- [평가 사례](evals/skill-selection.json)는 명시적 요청, 일반 DaleUI 요청, DaleUI를 사용하면 안 되는 음성 대조군으로 나뉩니다. 다섯 개와 여섯 개 선택지의 경계처럼 결과가 달라져야 하는 사례를 포함합니다.
- `skill`이 모든 사례를 통과하고 세 변형 모두 실행 오류가 없으면 종료 코드는 `0`입니다. 다른 변형의 채점 실패는 비교 기준으로만 기록합니다. 전체 실행은 모델 호출 36회입니다. DaleUI 작업 트리와 GitHub에는 쓰지 않습니다.
- `DALEUI_STATE_DIR` 아래 `evals/skill-*/summary.json`에서 변형별 통과·실패, 누락·과다 적용, 응답 형식 오류, 실행 오류와 소요 시간을 비교합니다. `trace.jsonl`에는 커밋·모델·사례 세트 해시와 사례별 기대값·원응답·채점 결과가 남습니다. 이전 결과를 덮어쓰지 않습니다.
- 스킬 문서를 바꾸기 전후의 커밋을 같은 모델과 사례 세트로 평가합니다. 실패 응답을 확인한 뒤 실제로 틀린 선택을 새 회귀 사례로 추가합니다. 애매한 답변은 사람이 먼저 검토하며, 이 평가는 모델 심판을 사용하지 않습니다.

서비스는 기본적으로 시작할 때와 이후 매시간 평가가 필요한지 확인합니다. 직전 자동 평가로부터 24시간이 지나면 최신 DaleUI `origin/HEAD`를 대상으로 전체 사례를 한 번 실행합니다(모델 호출 36회). 문서 변경이나 서비스 재시작이 있어도 같은 24시간 안에 다시 실행하지 않으며, 채점 실패나 모델 실행 오류는 결과를 남기고 다음 날 다시 평가합니다. 실패는 서비스 로그와 평가 파일에서 확인할 수 있으며 PR 게시나 병합에는 영향을 주지 않습니다. 끄려면 서비스 환경에 `DALEUI_SKILL_EVAL=0`을 설정합니다(systemd: `~/.config/daleui-harness.env`).

## 설계에 참고한 하네스와 평가 사례

| 참고 자료 | 참고한 부분 |
| --- | --- |
| [Hamel Husain의 제품 평가 가이드](https://hamel.dev/blog/posts/evals/) | 실제 사용 상황을 작은 회귀 사례로 만들고, 사례별 원응답과 판정을 남겨 실패를 분석하고 평가 세트를 보강하는 데 참고했습니다. |
| [OpenAI의 에이전트 스킬 평가 가이드](https://developers.openai.com/ko-KR/blog/eval-skills) | 명시적·암시적 요청과 음성 대조군을 나누고, 컴포넌트와 prop을 결정적으로 채점하는 데 참고했습니다. 자동 스킬 호출 자체는 측정하지 않습니다. |
| Sanity의 [`design-system-agent-tester`](https://github.com/sanity-labs/design-system-agent-tester) · [설계 글](https://www.sanity.io/engineering/design-system-evals) | 에이전트가 만든 결과를 별도의 검사로 평가합니다. Sanity는 생성된 UI를 평가하고, DaleUI 하네스는 생성된 테스트를 실행해 컴포넌트 동작을 검증합니다. |
| [Vercel의 에이전트 테스트 피라미드](https://vercel.com/blog/agent-evals) | 문제를 잡을 수 있는 가장 저렴한 검사를 먼저 선택합니다. 이 하네스는 문서의 로컬 링크 검사와 Docker에서 실행하는 동작·패키지 검사를 나눕니다. |
| [Cursor Bugbot의 리뷰 피드백](https://cursor.com/blog/bugbot-learning) | 리뷰 지적별로 반응을 받는 방식입니다. DaleUI 하네스는 👍/👎를 조회하지만 평점을 바탕으로 규칙을 자동 변경하지는 않습니다. |
| [*Harnesses That Improve Themselves*](https://arxiv.org/abs/2611.22299) | 검증을 모델의 판단과 분리하는 설계입니다. 모델은 테스트 후보를 제안할 수 있지만, 통과·실패는 격리된 실행 결과로 판정합니다. |
| [Cloudflare의 AI 기반 엔지니어링 표준 검토](https://blog.cloudflare.com/engineering-standards-enforcement/) | 표준 채택과 병합 차단을 분리하는 ADR 연계 참고 사례입니다. 현재 하네스는 ADR 준수 여부를 검사하거나 병합을 차단하지 않습니다. |
| [Callstack의 Figma-to-code 검증 루프](https://www.callstack.com/blog/building-reliable-ai-design-to-code-loops) · [Equinor EDS의 Figma 속성 ADR](https://github.com/equinor/design-system/blob/main/documentation/adr/0015-figma-component-property-naming.md) | 디자인 매핑·시각·동작 검증을 구분하는 참고 사례입니다. 현재 하네스는 Button의 Code Connect 대상 노드와 Storybook 게시 상태를 기록하며, 예제의 prop 매핑이나 픽셀은 검사하지 않습니다. |
| [BILL의 디자인 시스템 문서 조회 방식](https://www.bill.com/engineering/how-we-made-our-design-system-bilingual) | 현재 버전의 컴포넌트 문서를 조회하는 방식입니다. `bun run contract <daleui-package-directory> <component>`는 지정한 패키지 디렉터리의 버전과 컴포넌트 문서를 반환합니다. |
| [SparkFabrik의 리뷰 중심 하네스](https://www.sparkfabrik.com/en/blog/figma-to-code-agentic-design-system/) | 실제 리뷰에서 발견한 문제를 검증 기준으로 삼는 사례입니다. DaleUI에서는 [Toggle PR #1375](https://github.com/DaleStudy/daleui/pull/1375)를 검토하며 시안과 다른 색상은 시각 비교로, 제출 데이터 오류는 동작 테스트로 확인하는 기준을 논의했습니다. |
| [Airbnb 디자인 시스템](https://karrisaarinen.com/posts/building-airbnb-design-system/) · [Component Contracts for Figma](https://github.com/nvillapiano/component-contracts-figma) | 재사용 컴포넌트의 속성과 디자인 전용 상태를 구분하는 참고 사례입니다. 외부 계약을 DaleUI의 공개 API로 간주하지 않습니다. |
| [Cloudflare의 색상 감사](https://blog.cloudflare.com/thinking-about-color/) · [Harvey의 의미 기반 토큰](https://www.harvey.ai/blog/rebuilding-harveys-design-system-from-the-ground-up) · [Dembrandt](https://github.com/dembrandt/dembrandt) | 실제 사용 맥락의 색상·대비, 의미 기반 토큰, 브라우저에서 관측한 스타일을 구분하는 참고 사례입니다. 외부 토큰을 들여오거나 색상·대비를 자동 판정하지 않습니다. |

컴포넌트 탐색에서 테스트 동작을 참고하는 별도 소스는 [Ark UI](https://github.com/chakra-ui/ark), [Radix Primitives](https://github.com/radix-ui/primitives), [React Spectrum](https://github.com/adobe/react-spectrum), [Primer React](https://github.com/primer/react)입니다. [허용된 테스트 파일만](src/explore.ts) 가져와 DaleUI의 공개 API에 맞게 바꿉니다.

컴포넌트 탐색은 스타일이 포함된 디자인 시스템 [React Spectrum](https://github.com/adobe/react-spectrum), [Primer React](https://github.com/primer/react), [Material UI](https://github.com/mui/material-ui), [IBM Carbon](https://github.com/carbon-design-system/carbon), [Ant Design](https://github.com/ant-design/ant-design), [Mantine](https://github.com/mantinedev/mantine)의 테스트에서 사용자 동작과 접근성 사례를 참고합니다. Ant Design은 카드와 태그를, Mantine은 레이블 연결과 비밀번호 표시 전환을 보완합니다. [허용된 테스트 파일](src/explore.ts)만 등록된 브랜치의 커밋에 고정해 읽고, DaleUI의 공개 API에 맞춰 검증합니다. 외부 라이브러리의 스타일이나 API는 DaleUI의 요구 사항으로 간주하지 않습니다.