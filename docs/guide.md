# 하네스 운영 가이드

[README](../README.md) · [실행 환경](#quickstart) · [결과 확인](#results) · [브라우저 탐색](#browser) · [스킬 평가](#eval-run) · [ADR 기준](#adr)

## 스킬 선택 설치

저장소 루트에서 설치 경로 뒤에 필요한 스킬 이름을 적습니다. 이름을 생략하면 세 스킬을 모두 설치합니다.

```sh
bun run skills:install ../my-project/.claude/skills daleui-docs-review daleui-reference
```

설치한 폴더는 덮어쓰지 않습니다. 업데이트할 때는 기존 폴더를 스킬 검색 경로 밖에 백업한 뒤 재설치하고 새 세션에서 확인하세요. Bun 없이 지침만 쓰려면 [스킬 폴더](../skills/)를 직접 복사합니다. 이 경우 계약 조회·교정 검증 스크립트는 포함되지 않습니다.

<a id="quickstart" name="quickstart"></a>
## 서비스 실행

개인 프로젝트에서 [스킬만 사용한다면](../README.md#skills) 여기서부터는 필요 없습니다. 직접 운영할 때는 먼저 `read` 모드로 실행해 [저장된 결과](#results)를 확인하세요.

![서비스 모드와 실행 주기](scheduling.svg)

### 1. 실행 환경 준비

- **Bun 1.3.14 이상**, **Git**, **GitHub CLI (`gh`)**, **Docker**와 모델 실행기(기본 `omp` 또는 아래 외부 CLI)를 설치하고 PATH에 추가합니다.
- Docker 데몬을 시작하고 `docker info`가 성공하는지 확인합니다. Docker는 테스트에 쓰는 Bun 이미지를 내려받고, 샌드박스의 설치 단계에서 패키지 레지스트리에 접근할 수 있어야 합니다.
- PR 자동 게시(`comment`)에는 `whatever-thinking-ai` 전용 `gh` 프로필을 사용합니다. `gh api user --jq .login`이 다른 계정이거나 조회에 실패하면 게시하지 않습니다. 리뷰에는 AI 작성임을 명시합니다. 코드 리뷰에서 P1은 공개 동작 또는 패키지 계약 위반, P2는 문서 링크 오류입니다.
- `comment` 모드에서는 코드·문서 PR 모두 최초 한 번만 자동 리뷰합니다. 새 커밋만으로 다시 실행하지 않습니다. `read` 모드는 새 커밋을 계속 검사하지만 게시하지 않습니다.
- 코드 PR은 새 지적이 없어도 요약을 한 번 남깁니다. 자동 검사가 통과하면 **LGTM**, 검사 대상이 없거나 실패·미검증 항목이 있으면 해당 상태를 표시합니다. 시안과의 일치 여부는 사람이 따로 확인합니다. 게시 전 실행 오류는 한 번 재시도합니다. 재검토하면 첫 요약을 갱신합니다.
- 다시 검사하려면 PR 대화에 `@whatever-thinking-ai` 또는 `@whatever-thinking-ai 리뷰`만 새 댓글로 남깁니다. 여러 요청은 한 번으로 합칩니다. 자기 댓글, 봇, 인용문과 라인 답글은 호출하지 않습니다.
- `comment` 모드에서만 두 저장소의 최근 대화 댓글을 약 5초 간격으로 조건부 조회합니다. 변경이 없으면 GitHub 기본 한도를 쓰지 않습니다. 남은 한도가 500회 이하면 초기화까지 쉬고, 요청 제한이나 오류가 발생하면 대기 시간을 늘립니다. 해당 저장소에서 진행 중인 검토가 있으면 끝난 뒤 요청을 처리합니다. 신규 PR과 놓친 요청은 전체 점검이 끝나고 15분 뒤에 다시 확인합니다.
- `omp`에 사용할 모델 제공자 인증을 설정합니다. 기본 모델에 접근할 수 없으면 `HARNESS_MODEL`을 접근 가능한 `omp` 모델 ID로 지정합니다.



#### 문서 교정 CLI

Bun만 있으면 다른 에이전트에서도 다음 두 명령을 호출할 수 있습니다. GitHub나 모델에 접속하지 않고 검토 기록도 변경하지 않습니다. 표준 입력과 출력은 JSON이며 오류는 표준 오류와 0이 아닌 종료 코드로 전달합니다.

```sh
echo '{"file":"Switch.mdx","patch":"+스위치를 켜 보세요."}' | bun src/docs-review.ts prompt
echo '{"file":"Switch.mdx","patch":"+스위치를 켜 보세요.","suggestions":[{"original":"스위치를 켜 보세요.","rewrite":"스위치를 켭니다.","reason":"문서 종결형을 맞춥니다.","sources":[]}]}' | bun src/docs-review.ts validate
```

`patch`는 파일 하나의 unified diff 본문입니다. `prompt`가 `null`이면 검토할 한국어 본문이 없습니다. 그 외에는 반환된 `prompt`를 도구 권한 없는 모델에 전달하고, 응답 배열을 같은 입력의 `suggestions`로 넣어 `validate`를 호출합니다. 선택 사항인 `pr`은 교정 ID 계산에 사용합니다(기본 0).

#### 서비스에서 다른 모델 실행기 사용

`HARNESS_AI_COMMAND`에 신뢰하는 실행 파일과 고정 인자를 JSON 배열로 설정합니다. 예: `export HARNESS_AI_COMMAND='["/opt/review/bin/ai","--stdin"]'`. 실행기는 임시 디렉터리에서 셸 없이 실행되며, 표준 입력으로 지침과 요청을 받고 표준 출력에 최종 답변만 써야 합니다. 진단은 표준 오류로 보냅니다. 모델은 실행기에서 지정하고 평가 기록용 `HARNESS_MODEL`도 같은 이름으로 맞춥니다. 실패 시 다른 모델로 재시도하지 않습니다.

실행기는 서비스 환경을 상속합니다. PR 본문은 신뢰할 수 없으므로 **도구 실행, 저장소 접근, 세션 저장이 꺼진 실행기**만 연결하세요. 외부 실행기의 권한은 하네스가 강제하지 않습니다. 설정을 제거하면 기존 `omp` 실행 방식으로 돌아갑니다.

### 2. 저장소 설치

`daleui`와 하네스를 같은 상위 폴더에 둡니다. `daleui.com`은 GitHub API로 조회하므로 클론하지 않아도 됩니다.

```sh
git clone https://github.com/DaleStudy/daleui.git
git clone https://github.com/SimYunSup/daleui-review-harness.git
cd daleui-review-harness
bun install --frozen-lockfile
```

이미 DaleUI를 클론해 두었다면 다시 받을 필요는 없습니다. `DALEUI_REPO`를 그 체크아웃 경로로 지정하고, 그 저장소의 `origin`이 `DaleStudy/daleui`를 가리키는지 확인합니다.

### 3. 게시 없이 실행

`read` 모드로 시작하세요. 컴포넌트 탐색, 코드·문서 PR 검토, 스킬 평가는 실행하지만 GitHub에는 쓰지 않습니다.

```sh
DALEUI_PR_MODE=read bun src/service.ts
```

PowerShell:

```powershell
$env:DALEUI_PR_MODE = 'read'
bun src/service.ts
```

서비스는 포그라운드에서 실행됩니다. 시작할 때 각 작업의 실행 여부를 확인한 뒤 정해진 주기로 반복합니다. 중지하려면 `Ctrl+C`를 누릅니다. `off`는 PR 검토만 끄며 컴포넌트 탐색과 기본 스킬 평가는 계속합니다. `comment`는 코드 검토 요약과 검증된 지적, 문서 교정 리뷰를 실제 PR에 게시합니다. `read`는 결과만 저장합니다.

개발 중 테스트가 없는 신규 컴포넌트 경로를 실제 Docker/Vitest로 검증하려면 `DALEUI_DOCKER_SMOKE=1 bun test src/review.test.ts -t '테스트 없는 신규 컴포넌트'`를 실행합니다. 임시 저장소만 사용하며 GitHub에 쓰지 않습니다.

| 환경 변수 | 기본값 | 용도 |
| --- | --- | --- |
| `DALEUI_PR_MODE` | `off` | `off`, `read`, `comment` 중 하나 |
| `DALEUI_REPO` | 하네스 옆 `../daleui` | 검증할 DaleUI 체크아웃 |
| `DALEUI_STATE_DIR` | 하네스 안 `.harness` | 상태·증거·문서 평가를 저장할 디렉터리 |
| `HARNESS_MODEL` | `anthropic/claude-opus-5-5` | `omp`에서 사용할 모델 ID |
| `DALEUI_BROWSER_EXPLORE` | `1` | PR 모드와 독립적으로 Chromium 자동 탐색 실행. `0`이면 브라우저 탐색만 끔 |
| `DALEUI_SKILL_EVAL` | `1` | PR 모드와 독립적으로 하루 한 번 스킬 회귀 평가 자동 실행. `0`이면 끔 |

<a id="results" name="results"></a>
### 4. 결과 확인

기본 저장 위치는 `.harness/`입니다. `DALEUI_STATE_DIR`를 바꿨다면 조회할 때도 같은 경로를 지정하세요.

| 확인할 내용 | 저장 위치 |
| --- | --- |
| 탐색에서 발견한 실패와 재현 로그 | `explore.sqlite` → `evidence` |
| 브라우저 탐색 요약·재현된 문제·실행 오류 | `browser.sqlite` → `evidence` |
| 브라우저 화면·조작 기록·재현 테스트 | `browser/<컴포넌트>/<실행>/` |
| 코드 PR의 검사별 판정과 게시 상태 | `review.sqlite` → `evidence` |
| 문서 PR 교정안과 근거 | `docs/review.sqlite` → `evidence` |
| 스킬별 선택 결과와 소요 시간 | `evals/skill-*/summary.json` |

Discord 전송기가 연결된 환경에서는 Vitest와 브라우저 탐색에서 재현한 문제를 같은 채널로 보냅니다. 알림의 근거 ID(`fingerprint`)로 Vitest는 `explore.sqlite`, 브라우저는 `browser.sqlite`에서 기록을 찾을 수 있습니다. 전송기는 하네스와 별도로 운영합니다.

브라우저 알림에는 컴포넌트, 스토리, 입력 방식, 조작 순서, 문제 유형과 커밋을 표시합니다. 화면이나 입력값은 전송하지 않습니다. 같은 컴포넌트·스토리·문제 유형은 입력 방식이나 커밋이 달라도 한 번만 알립니다. 재현되지 않은 실패나 환경 오류는 알리지 않습니다.

탐색에서 발견한 **이슈 후보는 Discord로만** 전달합니다. PR 리뷰 게시와 별개로 GitHub 이슈는 생성하지 않습니다.

- 코드 리뷰 반응 조회: `bun run feedback:code <PR 번호>`
- 문서 교정안 조회·평가: `bun run feedback:docs list unrated`, `bun run feedback:docs vote <ID> <up|down> [이유]`
- 한국어 참고 자료 조회: `bun run feedback:docs refs Switch checked` 또는 `bun run feedback:docs refs 입력 오류`. 실시간 웹 검색이 아니라 검토해 둔 한국어 자료에서 주제에 맞는 설명과 원문 링크를 최대 6개 표시합니다.

문서 리뷰는 파일 경로와 추가된 본문에 맞춰 참고 자료를 고릅니다. 교정안에 인용한 자료만 `references`로 표시합니다. 예를 들어 [KRDS 토글 스위치](https://www.krds.go.kr/html/site/component/component_06_07.html)와 [TDS Switch](https://tossmini-docs.toss.im/tds-mobile/components/switch)는 상태를 설명하는 예시이고, [React 한국어 input](https://ko.react.dev/reference/react-dom/components/input)은 제어값과 초기값을 구분하는 참고 자료입니다. 인라인 코드, 영문 식별자, 수치나 마크다운 링크 대상이 바뀌는 교정은 제외합니다.

문서 교정은 [humanizer-ko](https://github.com/rkttu/humanizer-ko)의 절차를 따릅니다. [토스 TDS Button](https://tossmini-docs.toss.im/tds-mobile/components/button)과 [KRDS 버튼](https://www.krds.go.kr/html/site/component/component_05_02.html)은 사용 예제와 동작 설명의 참고 자료입니다. [원티드 Montage의 Action area](https://montage.wanted.co.kr/docs/components/actions/action-area/web)는 수동 문서 리뷰에서 설명을 예제 가까이에 두는 사례로 참고했습니다. 외부 문서는 DaleUI의 API와 동작을 판단하는 근거로 쓰지 않습니다.

## PR 검토와 재검토

- **코드**: 기존 테스트와 모델이 만든 검사는 참고용입니다. 의존성이나 빌드 설정이 바뀌면 등록한 회귀 검사도 참고용으로 남깁니다. 연결 이슈는 변경 컴포넌트 하나를 특정할 수 있을 때만 재현합니다. `coverage`에서 컴포넌트별·이슈별 결과와 미검증 사유를 확인합니다.
- **문서**: 초안과 리뷰 봇이 작성한 PR은 건너뜁니다. `bun.lock`과 npm 배포 정보, 릴리스 태그를 대조합니다. 잠금 파일이 없으면 정확한 버전만 허용하며, 버전을 확인하지 못하면 최신 구현을 대신 쓰지 않습니다.
- **재검토**: 문서 PR의 소유자·멤버·협업자는 PR 대화에 `@whatever-thinking-ai`, `@whatever-thinking-ai 리뷰`, `@whatever-thinking-ai review` 중 하나만 남겨 다시 요청할 수 있습니다. 제목에 `[skip docs-review]`를 넣거나 `skip-docs-review` 라벨을 붙여 일시 중지합니다.
- **처리 상태**: 코드·문서 모두 유효한 재검토 요청을 확인하면 각 요청 댓글에 눈 모양 반응을 남깁니다. 여러 요청을 한 번에 처리하면 완료 댓글은 하나입니다. 새 지적만 추가하고 최초 종합 리뷰를 갱신한 뒤, 새 지적이 없어도 검토한 커밋·결과와 요청 댓글·종합 리뷰 링크를 PR 대화에 남깁니다. 자동 리뷰나 스레드 상태 갱신에는 완료 댓글을 달지 않습니다. 사람이 스레드를 닫은 경우와 제안한 수정이 확인된 경우를 구분합니다. 승인과 병합은 사람이 결정합니다.

## 검증 환경

컴포넌트 탐색과 코드 검증은 지정한 커밋을 별도 Docker 볼륨에 풀어 실행합니다. 커밋하지 않은 변경은 검사에 포함하지 않습니다.

기본 브랜치 자동 탐색에서는 한 회차의 의존성을 한 번만 설치합니다. 같은 커밋의 Vitest와 브라우저 탐색이 겹치면 설치 결과를 함께 사용하되, 각 검사는 별도 복사본에서 실행합니다. 설치가 2분 안에 끝나지 않으면 해당 회차를 오류로 기록하고 다음 주기에 다시 시도합니다. 다운로드한 패키지는 설치 전용 Docker 볼륨에 보관합니다. PR 검토와 수동 실행은 이 캐시를 사용하지 않습니다.

![커밋 스냅샷에서 링크·테스트·패키지 검사를 실행하는 격리 단계](sandbox.svg)

<a id="browser" name="browser"></a>
## 브라우저 탐색

서비스를 시작할 때와 브라우저 탐색 종료 15분 후에 최신 기본 브랜치에서 한 컴포넌트의 스토리를 탐색합니다. 방문하지 않았거나 가장 오래전에 살펴본 컴포넌트부터 선택합니다. Chromium에서 키보드와 마우스를 각각 최대 8단계까지 `agent` 모드로 조작하고, 새 세션에서 재현 결과를 확인합니다. Vitest나 PR 검토의 완료를 기다리지 않습니다.

컴포넌트별로 최근 자동 실행 30개의 화면과 기록을 보관합니다. 수동 실행 기록은 자동으로 삭제하지 않습니다. `browser.sqlite`에는 실행별 커밋, 결과 경로, 조작 횟수, 판정과 오류가 남습니다. 브라우저 탐색 결과는 GitHub에 게시하지 않습니다.

아래 명령으로 직접 실행할 수도 있습니다. 목표가 정해진 탐색은 `bun run explore:switch [git-ref]`, 상위 라이브러리 버전 비교는 `bun run probe:upstream switch-controlled 5.39.3 5.40.3`으로 실행합니다.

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

[결과 뷰어](../report.html)에서 저장한 JSON 파일을 열 수 있습니다. 브라우저 탐색은 참고용이며 PR에 자동 게시하지 않습니다.

<a id="eval-run" name="eval-run"></a>
## DaleUI 스킬 회귀 평가

```sh
bun run eval:skill HEAD
bun run eval:skill HEAD explicit-radio-five
```

같은 한국어 요청을 같은 모델로 세 번 채점합니다. 달레 UI 자료 없음(`none`), `llms.txt`만 제공(`llms`), `SKILL.md` 파일만 제공(`skill`)입니다. 자료는 `DALEUI_REPO`의 지정 커밋에서 읽으므로 작업 트리 수정은 반영되지 않습니다. 모델에 도구를 주지 않습니다. 자동 스킬 로딩이나 UI 렌더링 검사가 아니라 **주어진 문서를 활용해 올바른 컴포넌트와 prop을 고르는지** 측정하는 1턴 평가입니다.

- [평가 사례](../evals/skill-selection.json)는 명시적 요청, 일반 DaleUI 요청, DaleUI를 사용하면 안 되는 음성 대조군으로 나뉩니다. 다섯 개와 여섯 개 선택지의 경계처럼 결과가 달라져야 하는 사례를 포함합니다.
- `skill`이 모든 사례를 통과하고 세 변형 모두 실행 오류가 없으면 종료 코드는 `0`입니다. 다른 변형의 채점 실패는 비교 기준으로만 기록합니다. 전체 실행은 모델 호출 36회입니다. DaleUI 작업 트리와 GitHub에는 쓰지 않습니다.
- `DALEUI_STATE_DIR` 아래 `evals/skill-*/summary.json`에서 변형별 통과·실패, 누락·과다 적용, 응답 형식 오류, 실행 오류와 소요 시간을 비교합니다. `trace.jsonl`에는 커밋·모델·사례 세트 해시와 사례별 기대값·원응답·채점 결과가 남습니다. 이전 결과를 덮어쓰지 않습니다.
- 스킬 문서를 바꾸기 전후의 커밋을 같은 모델과 사례 세트로 평가합니다. 실패 응답을 확인한 뒤 실제로 틀린 선택을 새 회귀 사례로 추가합니다. 애매한 답변은 사람이 먼저 검토하며, 이 평가는 모델 심판을 사용하지 않습니다.

서비스는 기본적으로 시작할 때와 이후 매시간 평가가 필요한지 확인합니다. 직전 자동 평가로부터 24시간이 지나면 최신 DaleUI `origin/HEAD`를 대상으로 전체 사례를 한 번 실행합니다(모델 호출 36회). 문서 변경이나 서비스 재시작이 있어도 같은 24시간 안에 다시 실행하지 않으며, 채점 실패나 모델 실행 오류는 결과를 남기고 다음 날 다시 평가합니다. 실패는 서비스 로그와 평가 파일에서 확인할 수 있으며 PR 게시나 병합에는 영향을 주지 않습니다. 끄려면 서비스 환경에 `DALEUI_SKILL_EVAL=0`을 설정합니다(systemd: `~/.config/daleui-harness.env`).

<a id="adr" name="adr"></a>
## ADR 후보 기준

ADR은 다음 사람이 같은 선택을 다시 할 때 **무엇을 택했고 왜 다른 방법을 택하지 않았는지** 알아야 하는 결정입니다. 댓글 수, 리액션 수, Resolve 여부는 합의의 근거가 아닙니다. 다음 세 질문에 모두 답할 수 있을 때만 후보로 제안합니다.

1. **어디까지 영향을 주나요?** 여러 컴포넌트·저장소에 적용할 공통 정책이거나, 한 컴포넌트라도 공개 API·접근성·폼 제출·디자인 토큰처럼 소비자가 의존해 되돌릴 때 마이그레이션이 필요한 계약인가요?
2. **무엇을 포기했나요?** 실제 대안이 둘 이상이고 선택에 따라 호환성, 사용성, 유지비 같은 결과가 달라지나요? 기존 규칙을 그대로 적용한 버그 수정은 제외합니다.
3. **근거를 다시 확인할 수 있나요?** 원래 이슈나 사람의 리뷰·회의록 링크와 영향을 받는 컴포넌트나 예제를 제시할 수 있나요? 같은 봇의 반복 지적은 독립된 증거가 아닙니다.

[팀 기여 가이드](https://github.com/DaleStudy/daleui/wiki/Contributing)에 맞춰 한 이슈에는 한 결정만 담습니다. 기존 ADR이나 논의가 있으면 그쪽에 연결합니다. 합의 전이면 대안과 미결 질문을 남기고, 팀 결정이 확인되면 **결정 한 문장 → 배경·영향 범위 → 대안과 채택 이유 → 비용·예외·재검토 조건 → 근거 링크** 순으로 ADR 초안을 제안합니다. 기존 결정을 바꾸는 경우에는 이전 기록을 연결하고 바뀐 전제를 명시합니다.

예를 들어 [폼 검증 방식 결정](https://github.com/DaleStudy/daleui/issues/1320#issuecomment-7858917550)은 네이티브 검증과 직접 검증 중 무엇을 택하는지, 어떤 요구가 생기면 재검토할지를 남길 후보입니다. 공통 문서 도입문은 스타일 가이드, 단일 결함은 회귀 테스트, 봇의 중복 알림은 하네스 운영 정책으로 분리합니다.

후보 선별은 수동 리뷰 스킬에서만 수행합니다. 봇은 팀 결정을 대신하거나 자동으로 커밋·PR 생성·규칙 적용을 하지 않습니다. ADR을 승인해도 자동 검사로 전환할지는 별도로 검토합니다.

<a id="references" name="references"></a>
## 참고 자료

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

컴포넌트 탐색은 스타일이 포함된 디자인 시스템 [React Spectrum](https://github.com/adobe/react-spectrum), [Primer React](https://github.com/primer/react), [Material UI](https://github.com/mui/material-ui), [IBM Carbon](https://github.com/carbon-design-system/carbon), [Ant Design](https://github.com/ant-design/ant-design), [Mantine](https://github.com/mantinedev/mantine)의 테스트에서 사용자 동작과 접근성 사례를 참고합니다. Ant Design은 카드와 태그를, Mantine은 레이블 연결과 비밀번호 표시 전환을 보완합니다. [허용된 테스트 파일](../src/explore.ts)만 등록된 브랜치의 커밋에 고정해 읽고, DaleUI의 공개 API에 맞춰 검증합니다. 외부 라이브러리의 스타일이나 API는 DaleUI의 요구 사항으로 간주하지 않습니다.
