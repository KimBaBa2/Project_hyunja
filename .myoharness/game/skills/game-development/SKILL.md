---
name: game-development
description: "게임 기능 구현·버그 수정·코드 설명·구조 비교·리팩토링·읽기 전용 리뷰의 범위와 검증을 정한다. 기획 토론만 요청한 경우는 제외한다."
---

# 개발 작업 선택

우선 [실행 범위](../../../core/EXECUTION.md)와 현재 제품의 실제 진입점·승인 범위를 확인한다.
설명만 요청한 경우 관련 구현과 한계까지만 답한다. 아래에서 요청한 동작만 선택한다.

| 요청 | 읽을 절차 |
|---|---|
| 새 동작 또는 기존 기능 확장 | [기능](../../workflows/feature.md) |
| 이상 동작의 원인 또는 수정 | [버그](../../workflows/bugfix.md) |
| 동작을 유지하면서 구조 변경 | [리팩토링](../../workflows/refactor.md) |
| 변경 검토 / 설계 비교 | [리뷰](../../workflows/review.md) / [설계](../../workflows/architecture-review.md) |
| 성능 개선·간헐 오류 | [반복 실험](../../workflows/iterative-improvement.md) |

실제 영향에 맞춰 [코드 책임](../../workflows/programming/README.md), [표현·자산](../../workflows/art/README.md),
[게임 규칙](../../workflows/design/README.md)을 함께 확인한다. 복잡할 때만 [작업 양식](../../templates/task-packet.md)을 사용한다.
[완료 기준](../../../core/COMPLETION.md)에 따라 결과와 검증을 구분한다. 개인 스킬이 없어도 이 절차로 진행한다.
