# Codex status line 설정

Codex의 `/statusline` 편집기는 Agent Dashboard의 레이아웃을 편집하지 않습니다. `$agent-dashboard` 스킬에 설정 화면을 열어 달라고 요청하거나, 설치된 플러그인 디렉터리에서 `node mcp/setup.mjs`를 실행하세요. 터미널에서 항목을 선택하고 순서를 변경하며 예시를 확인할 수 있습니다.

Windows 기본 경로:

```text
%APPDATA%\agent-dashboard\codex-statusline.json
```

기존 프리셋 설정도 사용할 수 있습니다.

```json
{
  "preset": "detailed"
}
```

지원 값은 `compact`, `normal`, `detailed`입니다. 설정 화면에서 저장한 항목 목록이 있으면 프리셋보다 우선합니다.

- `compact`: 모델, context, 5시간/7일 quota, 상태
- `normal`: 모델/사용량 줄과 작업공간, 세션 시간, burn rate, Todo 상태, agent 상태를 두 줄로 표시
- `detailed`: normal에 Git branch, 도구 상태, 재시작 방식, Codex 버전을 추가해 두 줄로 표시

Git branch는 workspace에서 읽고, 세션 시간은 provider가 해당 thread를 처음 본 시각부터 계산하며, burn rate는 Codex 누적 토큰으로 계산합니다. Codex가 제공하지 않는 Todo와 도구 상태는 숨기지 않고 `—`로 표시합니다. 자동 재시작은 statusline provider가 새 turn을 dispatch할 수 없으므로 지원하지 않으며 `Retry: manual`로 표시합니다.
