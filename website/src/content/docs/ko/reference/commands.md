---
title: 커맨드
description: 사용 가능한 모든 커맨드 레퍼런스
sidebar:
  order: 1
---

agent-dashboard는 7개의 커맨드를 제공합니다.

## /agent-dashboard:setup

상태줄 디스플레이 모드, 언어, 플랜, 테마를 설정합니다.

### 인자

- **인자 없음**: 대화형 모드 (질문을 통해 설정)
- **인자 있음**: 직접 설정 모드

| 인자 | 설명 | 기본값 |
|------|------|--------|
| `$1` | 디스플레이 모드 (`compact`, `normal`, `detailed`, `custom`) | `compact` |
| `$2` | 언어 (`auto`, `en`, `ko`) | `auto` |
| `$3` | 플랜 (`max`, `ultra`, `pro`) | `max` |
| `$4` | 커스텀 위젯 (custom 모드 전용, `"widget1,widget2\|widget3"`) | - |

### 사용 예시

```bash
# 대화형 모드
/agent-dashboard:setup

# 프리셋 모드
/agent-dashboard:setup normal
/agent-dashboard:setup compact en pro
/agent-dashboard:setup detailed ko max

# 커스텀 모드
/agent-dashboard:setup custom auto max "model,context,cost|projectInfo,todoProgress"
```

## /agent-dashboard:check-usage

모든 AI CLI(Claude, Codex, Gemini, Antigravity, z.ai)의 사용량 제한을 확인하고, 가장 여유 있는 CLI를 추천합니다.

### 인자

| 인자 | 설명 |
|------|------|
| (없음) | 컬러 인터랙티브 출력 |
| `--json` | 스크립팅용 JSON 출력 |
| `--lang ko` | 한국어로 출력 |
| `--lang en` | 영어로 출력 |

### 사용 예시

```bash
# 인터랙티브 출력
/agent-dashboard:check-usage

# JSON 출력
/agent-dashboard:check-usage --json

# 한국어 출력
/agent-dashboard:check-usage --lang ko
```

### 출력 내용

각 설치된 CLI의 사용량을 표시합니다:

- **Claude**: 5시간 및 7일 속도 제한, 리셋 시간
- **Codex**: 사용량 제한, 플랜 정보 (설치된 경우) — 각 윈도우는 실제 기간으로 표시 (Plus는 5시간 + 7일, Pro는 7일 하나)
- **Gemini**: 모델별 사용량 백분율 (설치된 경우)
- **Antigravity**: 모델 패밀리별 주간 quota — Gemini vs Claude+GPT (설치 시)
- **z.ai**: 토큰 및 MCP 사용량 (설정된 경우)

하단에 현재 사용량이 가장 낮은 CLI를 추천합니다.

## /agent-dashboard:setup-alias

터미널에서 `check-ai` 쉘 별칭을 설정합니다. macOS/Linux (zsh/bash) 및 Windows (PowerShell)를 지원합니다.

### 사용 예시

```bash
/agent-dashboard:setup-alias
```

설정 완료 후 터미널에서 직접 사용할 수 있습니다:

```bash
check-ai          # 컬러 출력
check-ai --json   # 스크립팅용 JSON 출력
```

### 지원 환경

- **macOS/Linux**: `~/.zshrc` 또는 `~/.bashrc`에 함수를 추가합니다.
- **Windows**: PowerShell 프로파일에 함수를 추가합니다.

별칭은 플러그인의 최신 버전을 자동으로 찾으므로, 플러그인 업데이트 후에도 별도 재설정 없이 동작합니다.

## /agent-dashboard:update

사용 가능한 각 호스트의 Agent Dashboard 플러그인을 업데이트합니다. 최신 버전이면
설치 변경 없이 종료합니다. 기존 statusLine 연동은 그대로 유지됩니다.

### 사용 예시

```bash
/agent-dashboard:update
```

### 사용 시점

각 marketplace 메타데이터를 새로 고치고 오래된 플러그인만 업데이트합니다. Claude Code와
Codex는 별도 설치를 사용하므로 각각 처리하며, Codex는 모든 세션을 종료해야 캐시를
교체할 수 있습니다.

### 동작 방식

1. marketplace 메타데이터를 새로 고치고 오래된 Agent Dashboard 플러그인만 업데이트합니다
2. 각 호스트가 업데이트되었는지 또는 이미 최신인지 보고합니다

`settings.json`이 변경된 경우 다음 상호작용부터 바로 적용됩니다 — 재시작은 필요하지 않습니다.

## /agent-dashboard-pane

대화 기록 옆에 패널을 열거나 닫습니다 (mod, Claude Code 2.1.289에서 확인). `on`, `off`, 뷰 이름을 받으며, 인자가 없으면 현재 상태를 반대로 바꿉니다(마지막 뷰 유지). 뷰 이름을 주면 해당 뷰로 패널을 열고, 이미 열려 있으면 그 자리에서 전환합니다.

```bash
/agent-dashboard-pane on
/agent-dashboard-pane off
/agent-dashboard-pane      # 인자 없음: 현재 상태 반대로
/agent-dashboard-pane turns   # dashboard | turns | agents | files | todos | errors | bg
```

뷰: `dashboard`(섹션형 개요, 기본), `turns`(프롬프트별 토큰/도구), `agents`(서브에이전트), `files`(수정한 파일), `todos`, `errors`(실패한 도구 호출), `bg`(백그라운드 작업). 뷰는 해당 세션에서만 유지됩니다. `dashboard` 뷰는 `modPane`을 지정하면 그 위젯 줄로 바뀝니다(미설정 = 개요). 각 뷰의 자세한 내용은 [Mod](/ko/guides/mods/)를 참고하세요.

## /agent-dashboard-band

프롬프트 위에 대시보드를 표시하고, 현재 세션에서만 statusLine을 숨깁니다.

```bash
/agent-dashboard-band on
/agent-dashboard-band off
/agent-dashboard-band      # 인자 없음: 현재 상태 반대로
```

레이아웃은 `modBand`(기본값: statusLine 레이아웃)를 따릅니다. `"modBandDefault": true`를 설정하면 세션 시작 시 자동으로 켜집니다. `settings.json`은 수정되지 않습니다. 자세한 내용은 [Mod](/ko/guides/mods/)를 참고하세요.
