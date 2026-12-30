#!/bin/sh
# One Claude Code hook: the event's JSON to the daemon, its answer to Claude Code. Once the answer is printed, the
# seq of the messages in it goes to a cursor file and the next hook acks it, so a message whose answer was lost
# (a timeout, a restart) comes again. Never fails: a hook must not break the session.
[ -n "$YAP_AGENT" ] && exit 0
h="${YAP_HOME:-$HOME/.yap}"
in=$(cat)
id=${YAP_SESSION:-$(printf '%s' "$in" | grep -o '"session_id" *: *"[^"]*"' | head -n 1 | sed 's/.*"\([^"]*\)"$/\1/')}
id=$(printf '%s' "$id" | tr -cd 'A-Za-z0-9_-')
c="$h/sessions/$id.cursor"
# With yap down any program can take its port. yap leaves a question here as it starts, with the answer only it can give:
# who answers something else gets neither the token nor what the session does.
is_yap() {
  [ -f "$h/hook" ] || return 0
  read -r ask want <"$h/hook"
  [ "$(curl -sf -m 2 "http://127.0.0.1:${YAP_PORT:-4170}/api/proof/$ask" 2>/dev/null)" = "{\"proof\":\"$want\"}" ]
}
# The session is idle now, and this waits in the background for a message to it. Exit 2 wakes it, and what is printed is
# yap's one line: the message comes with the turn that starts, through `prompt`. A harness that hosts the session
# (YAP_SESSION) wakes it itself, and a one-off run (sdk-*, and yap looks at the process too) would wait for this to end.
if [ "$1" = wait ]; then
  case $CLAUDE_CODE_ENTRYPOINT in sdk-*) exit 0 ;; esac
  [ -z "$YAP_SESSION" ] && [ -n "$CLAUDE_PID" ] || exit 0
  # The hook that runs beside this one may still carry the turn on.
  sleep 1
  tries=0
  while [ $tries -lt 10 ]; do
    out=
    is_yap && out=$(printf '%s' "$in" | curl -s -m 290 -w '\n%{http_code}' -H content-type:application/json \
      -H "x-yap-token: $(cat "$h/token" 2>/dev/null)" --data-binary @- \
      "http://127.0.0.1:${YAP_PORT:-4170}/api/hook/wait?pid=$CLAUDE_PID" 2>/dev/null)
    case ${out##*
} in
      # Nothing else wakes it: a yap from before this answers 200 to every hook, and each wake would lead to the next.
      200) case $out in 'yap: a message from '*) printf '%s\n' "${out%
*}" >&2; exit 2 ;; esac; exit 0 ;;
      204) tries=0 ;;
      # yap starts again: a moment, and it is back.
      '' | 000) tries=$((tries + 1)); sleep 3 ;;
      *) exit 0 ;;
    esac
  done
  exit 0
fi
is_yap || exit 0
# `claude -p` answers once and ends: what is left for whoever works here next is not for it.
once=
[ "$CLAUDE_CODE_ENTRYPOINT" = sdk-cli ] && once='&once=1'
ack=0
[ -n "$id" ] && [ -f "$c" ] && ack=$(cat "$c")
out=$(printf '%s' "$in" | curl -sf -m 2 -w '\n%header{x-yap-seq}' -H content-type:application/json \
  -H "x-yap-token: $(cat "$h/token" 2>/dev/null)" --data-binary @- \
  "http://127.0.0.1:${YAP_PORT:-4170}/api/hook/$1?ack=$ack$once${YAP_SESSION:+&session=$YAP_SESSION}${HC_TERMINAL_ID:+&terminal=$HC_TERMINAL_ID}" 2>/dev/null) || exit 0
seq=${out##*
}
printf '%s' "${out%
*}"
[ -n "$id" ] || exit 0
if [ "$1" = end ]; then rm -f "$c"; exit 0; fi
case $seq in '' | *[!0-9]*) ;; *) mkdir -p "$h/sessions" && printf '%s' "$seq" >"$c" ;; esac
exit 0
