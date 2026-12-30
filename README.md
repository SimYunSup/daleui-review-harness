<div align="center">

<a href="#workflow"><img src="./docs/cover.svg" width="100%" alt="DaleStudy · DaleUI 리뷰 하네스 · 코드와 문서의 검토 결과를 한곳에서 확인합니다." /></a>

# DaleUI 리뷰 하네스

**컴포넌트 동작을 재현하고, 사용 설명을 실제 구현과 대조합니다.**

[코드 저장소](https://github.com/DaleStudy/daleui)　·　[문서 사이트](https://www.daleui.com/)　·　[리뷰 피드백](https://github.com/DaleStudy/daleui/issues/1420)

[리뷰 과정](#workflow)　/　[검사 항목](#checks)　/　[스킬 설치](#skills)　/　[운영 가이드](docs/guide.md)

</div>

<a id="workflow" name="workflow"></a>
## 리뷰 과정

![코드와 문서의 근거를 확인한 뒤 기존 논의와 반례를 검토하고 결과를 요약합니다.](docs/workflow.svg)

| 등급 | 코드 PR | 문서 PR |
| --- | --- | --- |
| ![P1](https://img.shields.io/badge/P1-orange?style=flat) | 공개 동작·패키지 계약 위반 | 구현이나 명세와 다른 설명 |
| ![P2](https://img.shields.io/badge/P2-yellow?style=flat) | 잘못된 문서 링크 | 사용법을 오해할 수 있는 설명 |
| ![P3](https://img.shields.io/badge/P3-blue?style=flat) | — | 종합 리뷰에 모아 둔 문체·어휘 제안 |

코드 PR에는 지적이 없어도 결과를 남깁니다. **LGTM**은 실행한 자동 검사 범위에서 문제가 없다는 뜻이며, 사람의 승인이나 시안 비교를 대신하지 않습니다. 실패하거나 확인하지 못한 항목이 있으면 LGTM 대신 검사 상태를 표시합니다.

코드와 문서 모두 **자동 리뷰는 PR당 한 번**입니다. 새 커밋을 올려도 다시 시작하지 않습니다. 재검토하려면 PR 대화에 `@whatever-thinking-ai 리뷰`만 새 댓글로 남겨 주세요.

봇은 평소 약 5초 간격으로 새 댓글을 확인합니다. GitHub 호출 제한이 가까우면 조회를 쉬고, 15분 간격의 전체 점검에서도 누락된 요청을 찾습니다. 요청을 확인하면 해당 댓글에 눈 모양 반응을 남기고, 검토가 끝나면 새 지적이 없어도 검토한 커밋과 종합 리뷰 링크를 별도 댓글로 알립니다.

수정 후에는 답글 대신 **Resolve conversation**을 누르세요. 원문을 유지한다면 이유를 남겨 주세요. 재검토할 때 참고합니다.

<a id="checks" name="checks"></a>
## 검사 항목

### 01. 컴포넌트 탐색

![대상 커밋 고정 → 새 동작 테스트 작성 → 실패 재현 및 기록](docs/exploration.svg)

브라우저 탐색은 종료 15분 후, Vitest 탐색은 종료 60분 후 다시 시작합니다. 브라우저 에이전트는 키보드와 마우스로 스토리를 조작하고 새 세션에서 재현한 문제만 Discord 알림 후보로 기록합니다. 사람이 검토해 [회귀 사례](cases/)로 등록한 테스트만 코드 리뷰의 동작 판정에 사용합니다. [브라우저 탐색](docs/guide.md#browser) · [결과 뷰어](report.html)

### 02. 코드 PR 검증

![기준 커밋에서 통과한 검사가 변경 커밋에서 같은 이유로 두 번 실패하면 반례를 검토합니다.](docs/code-review.svg)

새 컴포넌트는 이전 버전과 비교하지 않고 공개 계약을 확인합니다. 실행하지 못한 검사는 미검증으로 남깁니다.

### 03. 문서 PR 교정

![패키지 버전 고정 → 구현과 한국어 본문 대조 → 이전 논의를 반영해 중복 제거](docs/docs-review.svg)

문서 재검토는 저장소 소유자·멤버·협업자만 요청할 수 있습니다.

### 04. 스킬 회귀 평가

![같은 한국어 요청을 자료 없음, llms.txt, SKILL.md 세 조건에서 비교합니다.](docs/skill-eval.svg)

[평가 사례](evals/skill-selection.json) · [실행 방법과 결과 해석](docs/guide.md#eval-run)

<a id="skills" name="skills"></a>
## 스킬 설치

Bun 1.3.14 이상에서 대상 프로젝트의 스킬 디렉터리를 지정합니다. 하네스 서버는 필요 없습니다.

```sh
bun run skills:install ../my-project/.agents/skills
```

| 스킬 | 용도 |
| --- | --- |
| [daleui-review](skills/daleui-review/SKILL.md) | 컴포넌트 동작·접근성·공개 API 검토 |
| [daleui-docs-review](skills/daleui-docs-review/SKILL.md) | 한국어 Markdown·MDX 교정 |
| [daleui-reference](skills/daleui-reference/SKILL.md) | 컴포넌트별 사용 지침과 출처 조회 |

[서비스 설치](docs/guide.md#quickstart) · [결과 확인](docs/guide.md#results) · [ADR 후보 기준](docs/guide.md#adr) · [참고 자료](docs/guide.md#references)
