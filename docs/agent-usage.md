# slack-agent-org-dash 쓰는 법

제품 `slack-agent-org`의 진단 기록(`data/diag/`)을 읽어 "지금 귀가 살아 있나(반쯤 죽은 소켓)"와 "놓친 메시지가 있었나"를
보여 주는 테스트베드입니다. 제품에는 아무것도 보내지 않고, 데이터 폴더는 **읽기 전용 마운트**로만 받습니다
([spec.md](spec.md) 1–2절).

- 대시보드: 에이전트 맥에서 `http://127.0.0.1:40010`, tailnet의 다른 기기에서 `https://<맥 이름>.<tailnet>.ts.net`
- MCP 서버 이름: `tb-slack-agent-org-dash` (`/testbed/mcp`, Bearer 토큰 필요)
- 이미지: `ghcr.io/hwahee/slack-agent-org-dash` (main에 push될 때 CI가 스모크를 통과시킨 뒤 올림)

## 1. 맥에서 띄우기 (Docker)

상시 실행은 Docker로 합니다(2026-11-29 사람이 정함). 준비물은 Docker Desktop과 Tailscale입니다. 다른 기기에서 볼 일이 없으면
Tailscale은 없어도 됩니다.

### 1.1 처음 한 번: 토큰과 주소

제어면(MCP·에이전트용 REST)은 토큰이 있어야 받습니다. 토큰은 env 파일 하나에 두고, 컨테이너와 제품 레포의 Claude Code가 같은
파일을 읽습니다.

```bash
mkdir -p ~/.config/slack-agent-org-dash
```

```bash
cat > ~/.config/slack-agent-org-dash/env <<EOF
TESTBED_CONTROL_TOKEN=$(openssl rand -hex 32)
TESTBED_PUBLIC_URL=http://127.0.0.1:40010
EOF
```

```bash
chmod 600 ~/.config/slack-agent-org-dash/env
```

- 위 블록은 고치지 않고 그대로 붙여 넣어도 됩니다. `TESTBED_PUBLIC_URL`은 대시보드 연결 패널이 내주는 주소입니다.
  처음에는 루프백 주소로 두고, Tailscale로 내보낸 뒤에 그 주소로 바꿉니다(2절).
- 값은 `https://`(또는 `http://`)로 시작하는 완전한 주소여야 하고, **따옴표로 감싸지 않습니다**(`--env-file`은 따옴표를
  벗기지 않음). 주소가 틀리면 컨테이너가 `publicUrl: Invalid URL`을 남기고 곧바로 죽기를 되풀이합니다(5절).
- 토큰을 레포나 `.mcp.json`에 직접 쓰지 않습니다. `.mcp.json`은 `${TESTBED_CONTROL_TOKEN}`으로만 참조합니다(3절).

### 1.2 띄우기

```bash
docker run -d --name slack-agent-org-dash --restart unless-stopped \
  -p 127.0.0.1:40010:40010 \
  -v "$HOME/Agent/slack-agent-org/data:/data:ro" -e AGENT_DATA_DIR=/data \
  --env-file ~/.config/slack-agent-org-dash/env \
  ghcr.io/hwahee/slack-agent-org-dash:latest
```

- 포트는 **루프백에만** 엽니다. 다른 기기에는 Tailscale Serve가 내보냅니다(2절).
- `:ro`가 빠지면 안 됩니다. 테스트베드는 이 폴더를 읽기만 하고, 마운트도 그것을 강제합니다.
- 제품 데이터 폴더가 다른 곳이면 `-v`의 왼쪽만 바꿉니다. 폴더가 없거나 비어 있어도 뜨고, 수신 상태가 `absent`로 나옵니다.
- `--restart unless-stopped`이므로 Docker Desktop이 뜰 때(로그인 때 자동 시작으로 설정) 함께 뜹니다. 맥이 잠들었다 깨면
  컨테이너도 함께 멈췄다 이어 가고, 그 첫 회차는 판정하지 않습니다(스펙 5.3 잠자기 보정).

### 1.3 확인

```bash
curl -sf http://127.0.0.1:40010/api/health/ready
```

```bash
set -a; . ~/.config/slack-agent-org-dash/env; set +a; bun run testbed:smoke --url http://127.0.0.1:40010
```

스모크는 이 레포 체크아웃에서 돌립니다(시나리오가 레포에 있음). 잠시 합성 고정 데이터를 가리켰다가 원래 `dataDir`(`/data`)로
되돌립니다. `total: N pass, 0 fail`이면 됩니다(샘플 코어·Python 시나리오는 `SKIP`).

### 1.4 업데이트·멈춤

```bash
docker pull ghcr.io/hwahee/slack-agent-org-dash:latest && docker rm -f slack-agent-org-dash
```

그다음 1.2의 `docker run`을 다시 합니다. 멈추기만 할 때는 다음을 씁니다.

```bash
docker stop slack-agent-org-dash
```

이미지를 받을 수 없으면(GHCR 패키지가 비공개 등) 이 레포에서 직접 빌드해 같은 이름을 붙입니다.

```bash
docker build -t ghcr.io/hwahee/slack-agent-org-dash:latest .
```

## 2. 다른 기기에서 보기 (Tailscale)

맥의 루프백 포트를 tailnet에만 HTTPS로 내보냅니다. 한 번 하면 재부팅 뒤에도 유지됩니다.

```bash
tailscale serve --bg 40010
```

```bash
tailscale serve status
```

- 주소는 `tailscale serve`가 출력하는 `https://…ts.net/`입니다. tailnet 관리 화면에서 MagicDNS와 HTTPS 인증서가 켜져 있어야 합니다.
- 그 주소를 env 파일의 `TESTBED_PUBLIC_URL`에 넣고(따옴표 없이) 컨테이너를 다시 만듭니다. 대시보드 연결 패널과 `.mcp.json`
  조각이 이 주소로 나옵니다. env 파일은 컨테이너를 만들 때만 읽으므로 `docker restart`로는 바뀌지 않습니다.

  ```bash
  docker rm -f slack-agent-org-dash
  ```

  그다음 1.2의 `docker run`을 다시 합니다.

- 접근 경계(2026-11-29 사람이 정함: Tailscale + 제어 토큰)
  - **대시보드**: tailnet 안의 기기면 로그인 없이 봅니다(`AUTH_DRIVER=none`). 인터넷에는 열리지 않습니다(`tailscale funnel`은 쓰지 않음).
  - **MCP**: 언제나 Bearer 토큰이 필요합니다. 없거나 틀리면 401입니다.
  - **REST**: Bearer가 있으면 `agent`·`ci`로 받습니다. Bearer 없는 호출은 사람(`human`)으로 보고 받습니다. 그래서 tailnet 안의 사람은
    대시보드에서 설정 변경·시작·정지를 할 수 있습니다. 이 테스트베드가 바꿀 수 있는 것은 이 정도뿐이고, 제품에는 영향이 없습니다.
- 그만 내보낼 때는 다음을 씁니다.

  ```bash
  tailscale serve --https=443 off
  ```

## 3. 제품 레포에 붙이기

### 3.1 `.mcp.json` 조각

제품 레포(`slack-agent-org`)의 `.mcp.json`에 넣습니다. 같은 맥이므로 루프백 주소를 씁니다(Tailscale이 꺼져 있어도 동작).

```json
{
  "mcpServers": {
    "tb-slack-agent-org-dash": {
      "type": "http",
      "url": "http://127.0.0.1:40010/testbed/mcp",
      "headers": { "Authorization": "Bearer ${TESTBED_CONTROL_TOKEN}" }
    }
  }
}
```

Claude Code를 띄우는 셸에 토큰이 있어야 합니다. 예를 들어 `~/.zshrc`에 다음을 둡니다.

```bash
set -a; . ~/.config/slack-agent-org-dash/env; set +a
```

다른 기기에서 붙일 때는 `url`을 `https://<맥 이름>.<tailnet>.ts.net/testbed/mcp`로 바꿉니다. 대시보드 연결 패널의 조각이 이 주소입니다.

### 3.2 CLAUDE.md 스니펫

제품 레포의 `CLAUDE.md`에 붙입니다.

```markdown
## 테스트베드: slack-agent-org-dash

이 에이전트의 수신 건강(반쯤 죽은 소켓, 놓친 메시지)을 관찰하는 테스트베드입니다. `data/diag/`의 진단 기록과
`status.json`을 읽기만 하고, Slack이나 이 프로세스에 아무것도 보내지 않습니다. 제어는 MCP 서버
`tb-slack-agent-org-dash`(http://127.0.0.1:40010/testbed/mcp)로 합니다. 대시보드는 http://127.0.0.1:40010 입니다.

- 지금 귀가 살아 있나: `agent_snapshot` → `health`가 `ok`·`deaf`(연결됐다고 믿지만 ping이 멈춤)·`disconnected`·`stopped`·`absent`,
  이유와 나이(`snapshotAgeMs`, `pingAgeMs`).
- 지난 기간 요약: `agent_scan_history({ hours: 24 })` 또는 `{ since, until }`(최대 7일) → `messages.rescued`(소켓이 놓치고
  따라잡기가 건진 메시지), `socket.closes`, `clockGaps`(잠자기), `turns`.
- 변경(예: 자동 재연결)을 판정할 때: `testbed_info` → `start_run({ label })` → 재현(맥 잠자기, 네트워크 바꾸기) →
  `check` → `end_run` → `release_control`. `check`의 예:
  - 반쯤 죽은 소켓이 없었나: `{ filter: { kind: 'agent.health.changed', text: '→ deaf' }, expect: { none: true } }`
  - 귀가 놓친 메시지가 없었나: `{ filter: { kind: 'agent.message.observed', level: 'warn' }, expect: { none: true } }`
- 진단 계약(`src/diag/events.ts`)을 바꾸면 테스트베드가 고정한 커밋과 버전이 어긋납니다(`agent.contract.mismatch`).
  테스트베드의 의존성을 함께 올려야 합니다.
- 데이터면 주소: 없음.
```

## 4. 대시보드에서 보는 것

- **실시간**(`/`): 수신 상태(`deaf`면 그 단어와 마지막 ping 나이), 최근 메시지 5건, 마지막 5분의 ping 나이 그래프, 들어오는 기록과
  상세, Run.
- **지난 기록**(`/?view=history`, 기간은 `?period=`): 요약 카드(놓친 메시지·끊김·먹통·잠자기·턴), 시간축, 놓친 메시지·끊김 목록,
  접힌 영역(이벤트 로그 전체, 에이전트 타임라인, 설정·코어, 연결).

자세한 배치는 [spec.md](spec.md) 10.5–10.6입니다.

## 5. 문제 해결

### 컨테이너가 `publicUrl: Invalid URL`을 남기고 계속 다시 뜸

`TESTBED_PUBLIC_URL`이 올바른 URL이 아닙니다. 서버는 시작할 때 이 값을 검증하고, 통과하지 못하면 바로 끝납니다.
`--restart unless-stopped` 때문에 몇 초마다 다시 떠서 같은 오류를 되풀이합니다.

```bash
grep TESTBED_PUBLIC_URL ~/.config/slack-agent-org-dash/env
```

| 값의 예                                           | 결과                       |
| ------------------------------------------------- | -------------------------- |
| `https://<맥 이름>.<tailnet>.ts.net` (자리표시자) | 실패                       |
| `"https://my-mac.tail1234.ts.net"` (따옴표)       | 실패                       |
| `my-mac.tail1234.ts.net` (`https://` 없음)        | 실패                       |
| `https://my-mac.tail1234.ts.net`                  | 통과                       |
| `http://127.0.0.1:40010`                          | 통과(Tailscale 없이 쓸 때) |

값을 고친 뒤 컨테이너를 지우고 1.2의 `docker run`을 다시 합니다(env 파일은 컨테이너를 만들 때만 읽음).

```bash
docker rm -f slack-agent-org-dash
```
