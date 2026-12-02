#!/usr/bin/env bash
# 安装 model-switch 扩展与技能到 ~/.pi/agent
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"

mkdir -p "$AGENT_DIR/extensions/model-switch" "$AGENT_DIR/skills/model-switch"
cp "$ROOT/pi/extensions/model-switch/index.ts" "$ROOT/pi/extensions/model-switch/core.ts" "$AGENT_DIR/extensions/model-switch/"
cp "$ROOT/pi/skills/model-switch/SKILL.md" "$AGENT_DIR/skills/model-switch/"

echo "installed to $AGENT_DIR"
echo "restart pi (or run /reload in the TUI) to load switch_model"
