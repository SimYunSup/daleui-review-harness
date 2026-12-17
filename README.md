# DaleUI 리뷰 하네스

[DaleUI](https://github.com/DaleStudy/daleui)의 컴포넌트 동작과 스킬 문서를 평가하고, [문서 사이트](https://github.com/DaleStudy/daleui.com)의 PR에서 한국어 교정이 필요한 대목을 찾습니다.

## 다른 AI에서 Agent Skills 사용

MCP 서버나 하네스 서비스 없이 필요한 스킬만 설치할 수 있습니다. 저장소 루트에서 Bun 1.3.14 이상으로 실행합니다. 첫 인자는 **대상 프로젝트**에서 AI가 스킬을 찾는 디렉터리입니다.

```sh
# Codex 등 .agents/skills를 읽는 도구에 세 스킬 설치
bun run skills:install ../my-project/.agents/skills

# Claude Code에 문서 리뷰와 조사만 설치
bun run skills:install ../my-project/.claude/skills daleui-docs-review daleui-reference
```

| 스킬 | 요청 예시 |
| --- | --- |
| [daleui-review](skills/daleui-review/SKILL.md) | DaleUI Switch 변경에서 제어 상태와 폼 제출이 어긋나는지 검토해 줘. |
| [daleui-docs-review](skills/daleui-docs-review/SKILL.md) | 이번 MDX 변경에서 독자가 오해할 한국어 설명을 찾아 교정해 줘. |
| [daleui-reference](skills/daleui-reference/SKILL.md) | 토글 버튼·스위치·체크박스의 선택과 해제, 키보드 조작을 한국어 공식 자료로 비교해 줘. |

설치한 `daleui-reference` 폴더에서 `bun scripts/refs.js Toggle Switch Checkbox "선택/해제"`처럼 여러 부품을 함께 조회할 수 있습니다. 결과는 부품(`component`)별로 이어지는 JSON 배열입니다. 자료의 종류(`kind`)와 제목·세부 URL을 확인합니다. 요약은 조사 출발점이며, 원문이나 사용 중인 버전에서 확인하지 못한 동작은 미확인으로 구분합니다.

설치 명령은 각 `SKILL.md`와 해당 검토에 필요한 Bun 스크립트를 함께 복사합니다. 설치 후 원본 저장소, GitHub 인증, 별도 모델 설정은 필요 없습니다. 기존 폴더는 덮어쓰지 않습니다. 업데이트할 때는 먼저 기존 폴더를 스킬 검색 경로 밖에 백업하세요. 설치 후 새 세션에서 스킬 목록을 확인하고 이름을 지정하거나 위와 같이 요청합니다. 자동 선택 여부는 사용하는 AI 도구에 따라 다릅니다.

Bun 없이 지침만 사용하려면 `skills/` 아래 원하는 폴더를 통째로 복사합니다. 이 경우 검토는 수동이며 계약 조회·교정 검증·자료 검색 스크립트는 제공되지 않습니다. 아래 서비스 설치는 자동 PR 검토를 운영할 때만 필요합니다.

## 동작 방식

[짝 프로젝트인 화면결](https://github.com/SimYunSup/hwamyeon-gyeol)은 화면에서 반복되는 구성을 찾고, 이 하네스는 구현과 한국어 문서를 검토합니다. 두 프로젝트 모두 **관찰 → 후보 제안 → 사람의 판단 → 회귀 사례로 검증** 순서로 개선합니다. 예를 들어 링크처럼 보이는 버튼은 화면결에서 분리 기준을 정하고, 여기서는 실제 이동·키보드 동작과 설명이 맞는지 확인합니다. 화면 관찰을 곧바로 API 계약으로 간주하지 않으며 두 도구는 독립적으로 실행됩니다.

### 실행 모드와 작업 주기

![PR 모드별 작업과 대기 주기, PR 모드와 독립적으로 기본 활성화되는 24시간 스킬 회귀 평가](docs/scheduling.svg)

### 01. 컴포넌트 탐색

![DaleUI 커밋 고정부터 테스트 생성·실패 재현·증거 저장까지](docs/exploration.svg)

#### 자율 브라우저 탐색 (수동, 참고 전용)

`bun run explore:browser`는 `DALEUI_REPO`(기본 `../daleui`)에서 커밋을 읽고 `src/components/<이름>/<이름>.stories.tsx`가 있는 컴포넌트를 고릅니다. 대상 작업 트리에 파일을 만들거나 수정하지 않습니다. Docker에서 실제 스토리를 렌더링한 뒤 화면마다 새로 발견한 조작 중 하나를 고릅니다. 기존 서비스의 Vitest 생성·PR 검토와 독립적이며 결과를 자동 게시하거나 `cases/`에 등록하지 않습니다.

```sh
# 컴포넌트를 지정하지 않으면 탐색하지 않았거나 가장 오래 전에 본 대상을 선택
bun run explore:browser

# 실제 조작은 미리 지정하지 않습니다. 컴포넌트와 스토리만 좁혀서 탐색할 수도 있습니다.
bun run explore:browser Checkbox --story Basic --steps 8
bun run explore:browser Select --mode hybrid --matrix
bun run explore:browser RadioGroup --persona keyboard --engine firefox --contrast --reduce-motion

# 바뀐 컴포넌트만 조사하거나, 모든 컴포넌트를 모델 없이 탐색
bun run explore:browser --since HEAD~1 --ref HEAD --mode robot
bun run explore:browser --all --mode robot
```

- `agent`(기본)는 매번 DOM·접근성 트리·시각 상태 요약과 최근 경로를 기존 모델 실행기에 전달합니다. 모델에는 원본 이미지나 실행 권한을 주지 않습니다. 모델이 제안한 기대 동작은 가설이며 자동 실패 판정에 쓰지 않습니다. `robot`은 모델 없이 미시도 동작을 우선합니다. `hybrid`는 상태를 다시 방문하거나 이전 실행에서도 이미 시도한 선택지만 남았을 때 모델을 호출합니다.
- `--steps`는 환경당 관찰 횟수입니다(1~32, 기본 8, 최초 렌더 포함, 재현 제외). 같은 상태의 같은 조작은 다시 선택하지 않습니다. 새 스토리를 열거나 이미 지나온 분기로 돌아가려면 이전 경로를 새 세션에서 따라갑니다. `--since`는 두 커밋 사이의 컴포넌트 폴더 변경을 비교합니다. 공통 소스·테마 설정·의존성이 변경되면 전체를 대상으로 합니다.
- `--matrix`는 Chromium 키보드, Firefox 마우스·고대비 요청, WebKit 터치·모션 감소 요청을 병렬 실행합니다. 한 번에 한 조건만 바꾸려면 `--matrix` 대신 `--engine`, `--persona`, `--contrast`, `--reduce-motion`을 개별 지정합니다. 브라우저 에뮬레이션이며 실기기나 스크린 리더를 대신하지 않습니다.
- `.harness/browser/<컴포넌트>/<실행>/report.json`을 `report.html`에서 엽니다. `DALEUI_STATE_DIR`로 저장 위치를 지정할 수 있습니다. 스크린샷과 DOM·접근성 스냅샷에는 스토리의 실제 내용이 담기므로 공개하기 전에 검토하세요. 같은 컴포넌트의 최근 30회 이력을 참고하며, 다른 경로에서 문제가 안 보였다는 이유만으로 해결로 판정하지 않습니다.
- 새 세션에서도 상태와 문제 목록이 일치한 경로만 Playwright 테스트(`*.spec.mjs`)로 내보냅니다. `bun run explore:browser --replay <파일>`로 기록한 커밋을, `--ref <비교 커밋>`을 덧붙여 다른 커밋을 검사합니다. 파일의 경로 데이터만 읽고 하니스의 브라우저 코드로 다시 구성해 격리 환경에서 실행합니다. 기존 결함이 남아 있거나 정상 경로의 상태가 달라지면 실패합니다. 자동 재현이 달라지거나 환경 오류가 난 경로는 통과로 처리하지 않습니다.

#### Switch 목표 탐색 (수동, Chromium)

`bun run explore:switch [git-ref]`는 `DALEUI_REPO`에서 지정한 커밋(기본 `HEAD`)의 실제 `Switch`와 Panda 스타일을 사용합니다. 작업 트리 대신 Git 스냅샷을 Docker에서 열고, 고정된 `bun.lock`으로 설치할 때만 네트워크를 허용합니다. Switch가 아직 기본 브랜치에 없다면 [구현 PR #1375](https://github.com/DaleStudy/daleui/pull/1375)의 커밋처럼 `src/components/Switch/Switch.tsx`와 공개 명세가 있는 버전을 지정하세요.

```sh
git -C ../daleui fetch --no-tags origin refs/pull/1375/head
bun run explore:switch FETCH_HEAD
```

- **비제어**: Tab → Space → Space로 초점과 켜짐·꺼짐 복귀를 확인합니다.
- **제어**: 꺼짐·켜짐 각각에서 부모가 `checked`를 유지한 채 Space로 변경을 요청하고, 별도 버튼으로 부모가 승인한 뒤 다시 확인합니다. `onChange`의 요청값과 실제 반영값을 구분합니다.
- **폼 초기화**: `defaultChecked`가 참인 상태에서 끈 뒤 reset 버튼을 누릅니다. 초기 표시·입력·폼 값과 비교하되, `defaultChecked`만으로 reset 복귀까지 보장한다고 판단하지 않습니다. 이 단계는 `observed`로 남기고 해당 커밋의 `skills/daleui/components.md` 명세를 함께 저장합니다.

각 경로를 새 브라우저 세션에서 두 번 실행합니다. 단계별로 직전 결과에 이어 입력·기대·실제·판정을 기록합니다. 이름이 있는 체크박스 또는 스위치의 접근성 상태와 `aria-checked` 원문, 실제 `input.checked`, 트랙과 손잡이 위치, `FormData`를 구분합니다. 네이티브 체크박스에 `aria-checked`가 없다는 이유만으로 실패하지 않습니다.

저장소의 `report.html`을 열어 `.harness/switch-goal.json`(`DALEUI_STATE_DIR`로 디렉터리 변경 가능)을 선택합니다. `reproduction`은 두 실행의 일치 여부, `missedBranches`는 오류·중단으로 확인하지 못한 경로입니다. `rerun`의 커밋 고정 명령으로 재실행하며, 같은 파일을 덮어쓰므로 비교하려면 먼저 복사합니다. 실패·실행 간 불일치·실행 오류는 종료 코드 `1`입니다.

이 결과는 **참고 전용**(`basis: reference`)입니다. 자동 검사, `cases/`, PR 게시와 연결되지 않습니다. GitHub Actions의 수동 **Exploration report** 워크플로는 결과 파일 없이 뷰어만 GitHub Pages에 배포합니다.

### 02. 코드 PR 검증

![변경 유형별 검사 선택, head와 base 비교, 중복 제거 및 게시 조건](docs/code-review.svg)

코드 PR 결과와 요약의 `coverage`에서 변경된 런타임 컴포넌트와 연결 이슈별로 검사 결과·근거·미검증 사유를 확인할 수 있습니다. 전체 테스트나 다른 컴포넌트의 통과로 빈칸을 채우지 않습니다. 연결 이슈 재현은 해당 이슈의 제목·본문·레이블에서 변경 컴포넌트 이름이 하나로 확인되는 경우에만 그 기존 컴포넌트에서 실행합니다. 기준에서도 통과한 프로브는 이슈를 재현하지 못한 것으로 남깁니다. 검사 부재나 모호한 대상만으로 게시하거나 같은 head를 계속 검사하지 않습니다. 실행 오류·불안정은 한 번 자동 재시도하며, 새 head나 재리뷰 요청은 별도로 처리합니다.

동작 프로브는 초기 상태 → 실제 입력 → 결과를 확인하고, 계약에 복귀가 있는 경우에만 반대 조작·reset·초점 복귀 등을 검사합니다. `checks[].observations`와 `baseObservations`는 실행 시도별로 입력과 측정한 기대값·실제값을 기록합니다. 빈 기록이나 중단 이후 단계는 관찰한 것으로 간주하지 않습니다. 정적 표시에는 입력이나 복귀를 요구하지 않습니다.

- **참고 결과 (`basis: reference`)**: DaleUI 자체 테스트, PR이 바꾼 테스트, 모델이 생성한 프로브와 이슈 재현 테스트는 결과를 기록하되 자동 게시하지 않습니다. 테스트가 없는 신규 컴포넌트는 생성한 프로브를 head에서 실행합니다.
- **게시 가능 근거 (`basis: harness`)**: 컴포넌트 동작은 하네스 저장소의 `cases/<컴포넌트>/<이름>.test.tsx`에 검토를 거쳐 등록한 테스트만 사용합니다. 이 검사는 PR의 Vitest 설정·setup 파일 대신 하네스 설정을 사용합니다. 의존성·빌드 도구 설정이 바뀐 PR에서는 등록 검사도 참고 결과로 남깁니다. 문서 링크와 패키지 계약 검사는 별도로 판정합니다.
- 기존 컴포넌트는 동일한 검사에서 merge-base가 통과하고 head에서 **같은 실패가 두 번** 반복되어야 게시 후보입니다. 신규 컴포넌트의 등록 검사는 head에서 계약 위반만 판정하며 회귀라고 부르지 않습니다. 실패가 달라지거나 실행이 깨지면 게시하지 않습니다.

게시 정책을 바꾸기 전에는 정상 PR과 실제 결함 PR의 고정 head/base를 게시 없이 재검증하고, 후보 누락·오탐과 모델 호출 수·실행 시간을 비교합니다. 동일한 게시 마커로 거를 수 있는 중복은 모델을 다시 호출하지 않습니다.

#### 상위 라이브러리 원인 분리 (수동)

1. PR head와 lockfile을 고정하고, 실제 브라우저에서 실패한 입력과 사용자 동작을 기록합니다.
2. 동일 버전의 상위 컴포넌트만으로 같은 동작을 재현합니다. Ark UI에서도 실패하면 가능한 경우 Ark UI 없이 Zag 머신을 직접 연결해 비교합니다. 네이티브 입력 등 정상 대조군도 같은 조건에서 실행합니다. 상위 라이브러리만 실패해도 DaleUI에 별도 문제가 없는 것은 아닙니다.
3. 수정이 포함된 정확한 버전에서 같은 시나리오를 다시 실행한 뒤, PR에도 버전을 올려 임시 적용하고 공개 API의 동작을 확인합니다. 버전, 기대값과 실제값, 상위 수정 링크를 함께 남깁니다. 실행 오류는 재현으로 판정하지 않습니다.

Switch의 제어 상태 사례는 아래 명령으로 Ark UI, 직접 연결한 Zag Switch, React 네이티브 체크박스를 제어값 유지·변경 조건에서 비교합니다. 레이블 클릭 후 트랙, 실제 입력, `FormData`를 Chromium에서 두 번 확인합니다.

```sh
bun run probe:upstream switch-controlled 5.39.3 5.40.3
```

두 인자는 각각 재현 버전과 비교할 정확한 Ark UI 버전입니다. 명령은 각 버전이 사용하는 Zag 버전과 결과를 출력합니다. `mcr.microsoft.com/playwright:v1.57.0-noble` 이미지를 사용하며, 의존성 설치를 제외하고 네트워크 없이 실행합니다. 이 프로브는 서비스 자동 검사 및 PR 게시 후보에 포함되지 않습니다. [Zag의 Switch 수정](https://github.com/chakra-ui/zag/commit/ffeb30ac6d519197f42c54087ac34f7cb43feb27)

### 03. 문서 PR 교정

![한국어 본문 선별, 원문 대조, 교정안 저장과 평가](docs/docs-review.svg)

`comment` 모드에서는 `daleui.com`의 열린 문서 PR에서 교정안의 원문이 확인된 추가 줄에 댓글을 달고, 여러 줄에 걸친 제안은 해당 줄 범위에 답니다. 줄을 한 곳으로 특정할 수 없는 제안은 게시하지 않습니다. 아직 줄 댓글을 남기지 않은 기존 PR도 검사합니다. 초안은 제외하고, 추가된 한국어 본문이 있는 커밋만 자동 게시합니다. 교정할 곳이 없으면 그 결과를 표시하며 승인이나 변경 요청은 하지 않습니다. 저장소 소유자·멤버·협업자가 PR 대화에 `@whatever-thinking-ai`, `@whatever-thinking-ai 리뷰`, `@whatever-thinking-ai review` 중 하나만 새 댓글로 남기면 같은 커밋도 다시 검토합니다.

### 04. 스킬 회귀 평가

최신 DaleUI 커밋을 고정한 뒤 한국어 사례 12개를 자료 없음, `llms.txt`, `SKILL.md` 조건에서 비교합니다. 컴포넌트와 prop을 규칙으로 채점하고 사례별 원응답과 판정을 저장합니다. 기본으로 하루 한 번 실행하며 PR에 게시하지 않습니다. [실행 방법과 결과 확인](#daleui-스킬-회귀-평가)

### 05. 공통 Docker 검증

![커밋 스냅샷에서 링크·테스트·패키지 검사를 실행하는 격리 단계](docs/sandbox.svg)

## 설치와 실행

### 1. 실행 환경 준비

- **Bun 1.3.14 이상**, **Git**, **GitHub CLI (`gh`)**, **Docker**와 모델 실행기(기본 `omp` 또는 아래 외부 CLI)를 설치하고 PATH에 추가합니다.
- Docker 데몬을 시작하고 `docker info`가 성공하는지 확인합니다. Docker는 테스트에 쓰는 Bun 이미지를 내려받고, 샌드박스의 설치 단계에서 패키지 레지스트리에 접근할 수 있어야 합니다.
- PR 자동 게시(`comment`)에는 `whatever-thinking-ai` 전용 `gh` 프로필을 사용합니다. `gh api user --jq .login`이 다른 계정이거나 조회에 실패하면 게시하지 않습니다. 리뷰에는 AI 작성임을 명시합니다. 코드 리뷰에서 P1은 공개 동작 또는 패키지 계약 위반, P2는 문서 링크 오류입니다.
- 코드 PR의 같은 커밋을 다시 검사하려면 PR 대화에 `@whatever-thinking-ai` 또는 `@whatever-thinking-ai 리뷰`만 새 댓글로 남깁니다. 15분 간격으로 확인하며 여러 요청은 한 번으로 합칩니다. 자기 댓글, 봇, 인용문과 라인 답글은 호출하지 않습니다. 기존 지적은 중복 게시하지 않으며 재검토에서는 새 지적이 없어도 종합 결과를 남깁니다.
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

서비스는 포그라운드에서 실행됩니다. 시작할 때 각 작업의 실행 여부를 확인한 뒤 정해진 주기로 반복합니다. 중지하려면 `Ctrl+C`를 누릅니다. `off`는 PR 검토만 끄며 컴포넌트 탐색과 기본 스킬 평가는 계속합니다. `comment`는 검증된 코드 지적과 문서 교정 리뷰를 실제 PR에 게시합니다. `read`는 결과만 저장합니다.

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

Discord 탐색 알림은 테스트 출처, 재현 조건, 기대 동작, Vitest가 기록한 실제 실패, 자동 판정을 구분합니다. 알림의 근거 ID(`fingerprint`)로 `explore.sqlite`의 `evidence`에서 실행한 테스트 원본과 로그 발췌를 찾을 수 있습니다.

탐색에서 발견한 **이슈 후보는 Discord로만** 전달합니다. PR 리뷰 게시와 별개로 GitHub 이슈는 생성하지 않습니다.

- 코드 리뷰 반응 조회: `bun run feedback:code <PR 번호>`
- 문서 교정안 조회·평가: `bun run feedback:docs list unrated`, `bun run feedback:docs vote <ID> <up|down> [이유]`
- 한국어 참고 자료 조회: `bun run feedback:docs refs Switch checked` 또는 `bun run feedback:docs refs 입력 오류`. 실시간 웹 검색이 아니라 검토해 둔 한국어 자료에서 주제에 맞는 설명과 원문 링크를 최대 6개 표시합니다.

문서 리뷰는 파일 경로와 추가된 본문에 맞춰 참고 자료를 고릅니다. 교정안에 인용한 자료만 `references`로 표시합니다. 예를 들어 [KRDS 토글 스위치](https://www.krds.go.kr/html/site/component/component_06_07.html)와 [TDS Switch](https://tossmini-docs.toss.im/tds-mobile/components/switch)는 상태를 설명하는 예시이고, [React 한국어 input](https://ko.react.dev/reference/react-dom/components/input)은 제어값과 초기값을 구분하는 참고 자료입니다. 인라인 코드, 영문 식별자, 수치나 마크다운 링크 대상이 바뀌는 교정은 제외합니다.

문서 교정은 [humanizer-ko](https://github.com/rkttu/humanizer-ko)의 절차를 따릅니다. [토스 TDS Button](https://tossmini-docs.toss.im/tds-mobile/components/button)과 [KRDS 버튼](https://www.krds.go.kr/html/site/component/component_05_02.html)은 사용 예제와 동작 설명의 참고 자료입니다. [원티드 Montage의 Action area](https://montage.wanted.co.kr/docs/components/actions/action-area/web)는 수동 문서 리뷰에서 설명을 예제 가까이에 두는 사례로 참고했습니다. 외부 문서는 DaleUI의 API와 동작을 판단하는 근거로 쓰지 않습니다.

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

ADR 후보를 선별할 때는 [Carbon RFC](https://github.com/carbon-design-system/rfcs#when-to-follow-this-process)의 중대한 변경 기준, [GOV.UK의 ADR 가이드](https://gds-way.digital.cabinet-office.gov.uk/standards/architecture-decisions.html)의 결정과 결과 기록 방식, [Equinor EDS의 ADR 운영 기준](https://github.com/equinor/design-system/blob/main/documentation/adr/0001-use-adr-for-architecture-decisions.md)을 참고했습니다. 이는 ADR 워크플로의 참고 자료이며 하네스의 자동 검사 규칙은 아닙니다.

컴포넌트 탐색은 스타일이 포함된 디자인 시스템 [React Spectrum](https://github.com/adobe/react-spectrum), [Primer React](https://github.com/primer/react), [Material UI](https://github.com/mui/material-ui), [IBM Carbon](https://github.com/carbon-design-system/carbon), [Ant Design](https://github.com/ant-design/ant-design), [Mantine](https://github.com/mantinedev/mantine)의 테스트에서 사용자 동작과 접근성 사례를 참고합니다. Ant Design은 카드와 태그를, Mantine은 레이블 연결과 비밀번호 표시 전환을 보완합니다. [허용된 테스트 파일](src/explore.ts)만 등록된 브랜치의 커밋에 고정해 읽고, DaleUI의 공개 API에 맞춰 검증합니다. 외부 라이브러리의 스타일이나 API는 DaleUI의 요구 사항으로 간주하지 않습니다.
