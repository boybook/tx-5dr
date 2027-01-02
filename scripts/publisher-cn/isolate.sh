#!/bin/bash
set -euo pipefail
# Configure only this disposable network namespace before starting the listener.
iptables -P OUTPUT DROP
iptables -A OUTPUT -o lo -j ACCEPT
for net in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 224.0.0.0/3; do
  iptables -A OUTPUT -d "$net" -j DROP
done
iptables -A OUTPUT -p tcp --dport 443 -j ACCEPT
export HOME=/home/node
exec setpriv --reuid=node --regid=node --clear-groups --bounding-set=-all --no-new-privs "$@"
