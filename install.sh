#!/bin/bash
set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
DIM='\033[2m'
NC='\033[0m'

echo ""
echo -e "${BOLD}Claude Project Manager (cpm)${NC}"
echo -e "${DIM}https://github.com/stamate/cpm${NC}"
echo ""

# Check Node.js
if ! command -v node &> /dev/null; then
    echo -e "${RED}Error: Node.js is not installed.${NC}"
    echo "  Install it from https://nodejs.org/ (v18 or later)"
    echo "  Or: curl -fsSL https://fnm.vercel.app/install | bash"
    exit 1
fi

NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
    echo -e "${RED}Error: Node.js 18+ required (found v$(node -v))${NC}"
    exit 1
fi
echo -e "  ${GREEN}✓${NC} Node.js $(node -v)"

# Check npm
if ! command -v npm &> /dev/null; then
    echo -e "${RED}Error: npm is not installed.${NC}"
    exit 1
fi
echo -e "  ${GREEN}✓${NC} npm $(npm -v)"

# Install
echo ""
echo -e "  Installing cpm..."
npm install -g github:stamate/cpm 2>&1 | tail -1
echo ""

# Verify
if command -v cpm &> /dev/null; then
    echo -e "  ${GREEN}✓${NC} cpm installed successfully"
    echo ""
    echo -e "${BOLD}Get started:${NC}"
    echo "  cpm list          List all your Claude Code projects"
    echo "  cpm show <name>   Show project details"
    echo "  cpm stats         Usage statistics"
    echo "  cpm config        Show plugins, skills, hooks, API keys"
    echo "  cpm --help        All commands"
    echo ""
else
    echo -e "${YELLOW}Warning: cpm was installed but is not on your PATH.${NC}"
    echo "  You may need to add npm's global bin to your PATH:"
    echo "  export PATH=\"\$(npm prefix -g)/bin:\$PATH\""
    echo ""
fi
