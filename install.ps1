# 安装 model-switch 扩展与技能到 ~/.pi/agent
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$agentDir = if ($env:PI_CODING_AGENT_DIR) { $env:PI_CODING_AGENT_DIR } else { Join-Path $HOME ".pi/agent" }

$extDir = Join-Path $agentDir "extensions/model-switch"
$skillDir = Join-Path $agentDir "skills/model-switch"
New-Item -ItemType Directory -Force -Path $extDir, $skillDir | Out-Null

Copy-Item (Join-Path $root "pi/extensions/model-switch/index.ts") $extDir -Force
Copy-Item (Join-Path $root "pi/extensions/model-switch/core.ts") $extDir -Force
Copy-Item (Join-Path $root "pi/skills/model-switch/SKILL.md") $skillDir -Force

Write-Host "installed to $agentDir"
Write-Host "restart pi (or run /reload in the TUI) to load switch_model"
