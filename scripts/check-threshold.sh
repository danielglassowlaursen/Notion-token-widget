#!/bin/bash
# Check daily cost threshold and switch model if exceeded
# Usage: ./check-threshold.sh [threshold_usd]
# Called by token-usage-sync.py or cron

THRESHOLD=${1:-50}
WIDGET_DIR="$(dirname "$(dirname "$0")")"
STATE_FILE="$WIDGET_DIR/.killswitch-state.json"
LOG_FILE="$WIDGET_DIR/.killswitch.log"

# Get today's date
TODAY=$(date +%Y-%m-%d)

# Read DATA from index.html to get today's cost
# Extract the JSON DATA object
DATA_JSON=$(grep -o 'const DATA = {[^;]*' "$WIDGET_DIR/index.html" | sed 's/const DATA = //')

if [ -z "$DATA_JSON" ]; then
  echo "[$TODAY] ERROR: Could not read DATA from index.html" >> "$LOG_FILE"
  exit 1
fi

# Calculate today's cost using python
TODAY_COST=$(python3 -c "
import json, datetime
data = json.loads('''$DATA_JSON''')
today = datetime.date.today().isoformat()
total = sum(e.get('cost', 0) for e in data.get('entries', []) if e.get('date', '').startswith(today))
print(f'{total:.2f}')
" 2>/dev/null)

if [ -z "$TODAY_COST" ]; then
  TODAY_COST="0.00"
fi

echo "[$TODAY] Cost: \$$TODAY_COST / Threshold: \$$THRESHOLD"

# Check if over threshold
OVER=$(python3 -c "print('yes' if float('$TODAY_COST') > float('$THRESHOLD') else 'no')")

if [ "$OVER" = "yes" ]; then
  echo "[$TODAY] ⚠ THRESHOLD EXCEEDED: \$$TODAY_COST > \$$THRESHOLD" >> "$LOG_FILE"
  
  # Check if already in emergency mode
  ALREADY_EMERGENCY=$(python3 -c "
import json
try:
    s = json.load(open('$STATE_FILE'))
    ls = s.get('lastSwitch', 0) or 0
    import time
    # Only switch if last switch was more than 1 hour ago
    if time.time() - ls/1000 < 3600:
        print('cooldown')
    elif s.get('currentModel', '').endswith('sonnet-4-20250514'):
        print('already')
    else:
        print('switch')
except:
    print('switch')
" 2>/dev/null)
  
  if [ "$ALREADY_EMERGENCY" = "switch" ]; then
    echo "[$TODAY] Switching to Sonnet..." >> "$LOG_FILE"
    openclaw models set anthropic/claude-sonnet-4-20250514 2>&1 >> "$LOG_FILE"
    
    # Update state file
    python3 -c "
import json, time
state = {'lastSwitch': int(time.time()*1000), 'currentModel': 'anthropic/claude-sonnet-4-20250514', 'switchLog': []}
try:
    state = json.load(open('$STATE_FILE'))
except: pass
state['lastSwitch'] = int(time.time()*1000)
state['currentModel'] = 'anthropic/claude-sonnet-4-20250514'
state.setdefault('switchLog', []).append({
    'time': int(time.time()*1000),
    'action': 'emergency',
    'model': 'anthropic/claude-sonnet-4-20250514',
    'success': True,
    'trigger': 'auto-threshold'
})
json.dump(state, open('$STATE_FILE', 'w'), indent=2)
"
    echo "[$TODAY] ✓ Switched to Sonnet (auto-threshold)" >> "$LOG_FILE"
  else
    echo "[$TODAY] Skip: $ALREADY_EMERGENCY" >> "$LOG_FILE"
  fi
else
  echo "[$TODAY] OK: Under threshold" 
fi
