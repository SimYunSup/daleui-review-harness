# DaleUI 리뷰 하네스

[DaleUI](https://github.com/DaleStudy/daleui)의 컴포넌트를 테스트하고, [문서 사이트](https://github.com/DaleStudy/daleui.com)의 PR에서 한국어 교정이 필요한 대목을 찾습니다.

## 동작 방식

### 실행 모드와 작업 주기

![off, read, comment 모드에서 실행되는 작업과 대기 주기](docs/scheduling.svg)

### 01. 컴포넌트 탐색

![DaleUI 커밋 고정부터 테스트 생성·실패 재현·증거 저장까지](docs/exploration.svg)

### 02. 코드 PR 검증

![변경 유형별 검사 선택, head와 base 비교, 중복 제거 및 게시 조건](docs/code-review.svg)

### 03. 문서 PR 교정

![한국어 본문 선별, 원문 대조, 교정안 저장과 평가](docs/docs-review.svg)

### 04. 공통 Docker 검증

![커밋 스냅샷에서 링크·테스트·패키지 검사를 실행하는 격리 단계](docs/sandbox.svg)

## 설치와 실행

### 1. 실행 환경 준비

- **Bun 1.3.14 이상**, **Git**, **GitHub CLI (`gh`)**, **Docker**, **`omp`**를 설치하고 PATH에 추가합니다.
- Docker 데몬을 시작하고 `docker info`가 성공하는지 확인합니다. Docker는 테스트에 쓰는 Bun 이미지를 내려받고, 샌드박스의 설치 단계에서 패키지 레지스트리에 접근할 수 있어야 합니다.
- `gh auth login`으로 로그인하고 `gh auth status`를 확인합니다. PR·코멘트 조회에는 읽기 권한이 필요합니다. `comment`를 사용할 계정은 `DaleStudy/daleui` PR에 코멘트를 남길 수 있어야 합니다.
- `omp`에 사용할 모델 제공자 인증을 설정합니다. 기본 모델에 접근할 수 없으면 `HARNESS_MODEL`을 접근 가능한 `omp` 모델 ID로 지정합니다.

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

아래 명령은 컴포넌트를 탐색하고 코드·문서 PR을 검토하지만 GitHub에 쓰지 않습니다.

```sh
DALEUI_PR_MODE=read bun src/service.ts
```

PowerShell:

```powershell
$env:DALEUI_PR_MODE = 'read'
bun src/service.ts
```

서비스는 포그라운드에서 실행됩니다. 작업은 시작할 때 한 번 실행되고 각 작업의 대기 시간이 지나면 다시 실행됩니다. 중지하려면 `Ctrl+C`를 누릅니다. `off`는 탐색만 실행하며, `comment`는 검증된 코드 지적을 실제 PR에 게시합니다. 문서 교정안은 어느 모드에서도 게시하지 않습니다.

| 환경 변수 | 기본값 | 용도 |
| --- | --- | --- |
| `DALEUI_PR_MODE` | `off` | `off`, `read`, `comment` 중 하나 |
| `DALEUI_REPO` | 하네스 옆 `../daleui` | 검증할 DaleUI 체크아웃 |
| `DALEUI_STATE_DIR` | 하네스 안 `.harness` | 상태·증거·문서 평가를 저장할 디렉터리 |
| `HARNESS_MODEL` | `anthropic/claude-opus-5-5` | `omp`에서 사용할 모델 ID |

### 4. 결과 확인

상태 디렉터리에서 탐색 결과는 `explore.sqlite`, 코드 PR 검사 결과는 `review.sqlite`, 문서 교정안은 `docs/review.sqlite`의 `evidence` 테이블에 기록됩니다. 사용자 지정 `DALEUI_STATE_DIR`를 썼다면 문서 평가 명령에도 같은 값을 설정합니다.

- 코드 리뷰 반응 조회: `bun run feedback:code <PR 번호>`
- 문서 교정안 조회·평가: `bun run feedback:docs list unrated`, `bun run feedback:docs vote <ID> <up|down> [이유]`

문서 교정은 [humanizer-ko](https://github.com/rkttu/humanizer-ko)의 절차를 따릅니다. 국내 디자인 시스템 문서는 용례를 참고하는 데 쓰며, DaleUI의 API와 동작을 판단하는 근거로 쓰지 않습니다.
