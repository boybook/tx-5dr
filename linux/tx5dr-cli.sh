#!/bin/bash
# /usr/bin/tx5dr — TX-5DR service management CLI
set -euo pipefail

for _d in /usr/share/tx5dr/lib "$(dirname "$0")/../lib"; do
    if [[ -f "$_d/common.sh" ]]; then LIB_DIR="$_d"; break; fi
done
if [[ -z "${LIB_DIR:-}" ]]; then echo "ERROR: Cannot find lib/common.sh" >&2; exit 1; fi
# shellcheck source=lib/common.sh
source "$LIB_DIR/common.sh"
# shellcheck source=lib/checks.sh
source "$LIB_DIR/checks.sh"
load_config

ensure_nodejs_ready() {
    if check_nodejs; then
        return 0
    fi
    log_fail "Node.js $(nodejs_requirement_detail)"
    echo -e "  ${_DIM}Run: sudo tx5dr doctor --fix${_NC}"
    return 1
}

cmd_start() {
    echo "$(msg STARTING)"
    ensure_nodejs_ready || exit 1
    sudo systemctl start tx5dr
    echo -n "  "
    if wait_for_port "${API_PORT}" 60; then log_ok "$(msg PORT_READY "$API_PORT") (backend)"; else log_fail "$(msg PORT_FAIL "$API_PORT" "60")"; sudo journalctl -u tx5dr -n 10 --no-pager 2>/dev/null | sed 's/^/    /'; exit 1; fi
    if ! check_nginx_running 2>/dev/null; then sudo systemctl start nginx 2>/dev/null || true; fi
    echo -n "  "
    if wait_for_port "${HTTP_PORT}" 5; then log_ok "$(msg PORT_READY "$HTTP_PORT") (nginx)"; else log_warn "$(msg PORT_FAIL "$HTTP_PORT" "5")"; fi
    sleep 1
    echo ""
    log_info "$(msg START_OK)"
    echo -e "  ${_BOLD}Web UI:${_NC} $(get_web_url)"
    echo -e "  ${_BOLD}Plugins:${_NC} ${PLUGIN_DIR}"
    echo -e "  ${_DIM}$(msg OPEN_URL)${_NC}"
    if ! check_ssl; then echo ""; log_warn "$(msg SSL_NOT_CONFIGURED)"; echo -e "  ${_DIM}$(msg SSL_HINT)${_NC}"; fi
}

cmd_stop() {
    echo "$(msg STOPPING)"
    sudo systemctl stop tx5dr
    log_ok "$(msg STOP_OK)"
}

cmd_restart() {
    echo "$(msg RESTARTING)"
    ensure_nodejs_ready || exit 1
    sudo systemctl restart tx5dr
    echo -n "  "
    if wait_for_port "${API_PORT}" 60; then log_ok "$(msg PORT_READY "$API_PORT") (backend)"; else log_fail "$(msg PORT_FAIL "$API_PORT" "60")"; sudo journalctl -u tx5dr -n 10 --no-pager 2>/dev/null | sed 's/^/    /'; exit 1; fi
    if ! check_nginx_running 2>/dev/null; then sudo systemctl start nginx 2>/dev/null || true; fi
    echo -n "  "
    if wait_for_port "${HTTP_PORT}" 5; then log_ok "$(msg PORT_READY "$HTTP_PORT") (nginx)"; else log_warn "$(msg PORT_FAIL "$HTTP_PORT" "5")"; fi
    echo ""
    log_info "$(msg START_OK)"
    echo -e "  ${_BOLD}Web UI:${_NC} $(get_web_url)"
}

cmd_status() {
    echo ""
    echo -e "${_BOLD}TX-5DR Status${_NC}"
    echo "─────────────────────────────────────"
    local srv_status ngx_status be_status http_status ip version
    srv_status=$(get_systemd_state tx5dr)
    ngx_status=$(get_systemd_state nginx)
    be_status="closed"; is_port_open "${API_PORT}" && be_status="open"
    http_status="closed"; is_port_open "${HTTP_PORT}" && http_status="open"
    ip=$(get_local_ip)
    version="unknown"; [[ -f /usr/share/tx5dr/version ]] && version=$(cat /usr/share/tx5dr/version)
    echo -e "  Server:     ${srv_status}"
    echo -e "  Nginx:      ${ngx_status}"
    echo -e "  Backend:    port ${API_PORT} ${be_status}"
    echo -e "  Web UI:     port ${HTTP_PORT} ${http_status} → http://${ip:-localhost}:${HTTP_PORT}"
    if check_ssl; then
        local ssl_status="closed"; is_port_open "${SSL_PORT}" && ssl_status="open"
        echo -e "  HTTPS:      port ${SSL_PORT} ${ssl_status} → https://${ip:-localhost}:${SSL_PORT}"
    else
        echo -e "  HTTPS:      ${_YELLOW}not configured${_NC} ${_DIM}(run: sudo tx5dr doctor --fix)${_NC}"
    fi
    echo -e "  Realtime:   rtc-data-audio UDP ${RTC_DATA_AUDIO_UDP_PORT:-50110}, fallback ws-compat"
    if check_nodejs; then
        echo -e "  Node.js:    $(nodejs_requirement_detail)"
    else
        echo -e "  Node.js:    ${_YELLOW}$(nodejs_requirement_detail)${_NC} ${_DIM}(run: sudo tx5dr doctor --fix)${_NC}"
    fi
    echo -e "  Version:    ${version}"
    echo -e "  Data Dir:   ${DATA_DIR}"
    echo -e "  Plugins:    ${PLUGIN_DIR}"
}

cmd_token() {
    case "${1:-}" in
        --reset|reset)
            sudo rm -f "${CONFIG_DIR}/.admin-token" 2>/dev/null || true
            log_info "$(msg TOKEN_RESET)"
            cmd_restart
            ;;
        *)
            local token_file="${CONFIG_DIR}/.admin-token"
            if [[ -f "$token_file" ]]; then echo -e "${_BOLD}$(msg TOKEN_LABEL):${_NC} $(sudo cat "$token_file")"; else log_warn "$(msg TOKEN_NOT_FOUND)"; fi
            ;;
    esac
}

read_local_build_info_value() {
    local key="$1" file="/usr/share/tx5dr/build-info.json"
    [[ -f "$file" ]] || return 1
    if command -v node >/dev/null 2>&1; then
        env LOOKUP_KEY="$key" node - "$file" <<'NODE'
const fs = require("fs");
const file = process.argv[2];
const key = process.env.LOOKUP_KEY;
try {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const value = data[key];
  if (typeof value === "string") process.stdout.write(value);
} catch {
  process.exit(1);
}
NODE
        return
    fi
    grep -oP "\"${key}\":\s*\"\K[^\"]+" "$file" | head -1
}

confirm_same_nightly_update() {
    local current_label="$1" remote_label="$2"
    if [[ ! -t 0 || ! -t 1 ]]; then
        log_warn "Local nightly already matches remote (${remote_label}); skipping. Use 'tx5dr update --force' to reinstall."
        return 1
    fi

    local answer
    printf "Local nightly already matches remote (%s). Overwrite install? [y/N] " "$remote_label"
    read -r answer
    case "$answer" in
        y|Y|yes|YES) return 0 ;;
        *) log_info "Update cancelled; current version remains ${current_label}."; return 1 ;;
    esac
}

cmd_update() {
    ensure_nodejs_ready || return 1
    export TX5DR_CONFIG_DIR="$CONFIG_DIR" TX5DR_DATA_DIR="$DATA_DIR" TX5DR_DOWNLOAD_BASE_URL
    node /usr/share/tx5dr/packages/server/dist/scripts/update-cli.js "$@"
}

cmd_doctor_fix_internal() {
    require_root
    load_config
    detect_os
    check_nodejs || fix_nodejs || true
    check_unzip || fix_unzip || true
    check_glibcxx || fix_glibcxx || true
    check_nginx_installed || fix_nginx || true
    check_nginx_realtime_proxy_config || fix_nginx_realtime_proxy_config || true
    check_nginx_upload_body_size_config || fix_nginx_upload_body_size_config || true
    check_rtc_data_audio_udp_config || true
    fix_rtc_data_audio_firewall || true
    check_tx5dr_user || fix_tx5dr_user_groups || true
    if ! check_ssl_cert_files; then generate_self_signed_cert || true; elif check_ssl_cert_is_self_signed && ! check_ssl_cert_validity; then renew_self_signed_cert || true; fi
    if check_ssl_cert_files && check_nginx_installed && ! check_nginx_ssl_block; then fix_nginx_ssl_config || true; fi
    if command -v getenforce &>/dev/null && [[ "$(getenforce 2>/dev/null)" == "Enforcing" ]]; then fix_selinux_nginx "${HTTPS_PORT:-8443}" || true; fi
    run_doctor
}

cmd_doctor() {
    case "${1:-}" in
        --fix|fix) if [[ $EUID -ne 0 ]]; then exec sudo "$0" __doctor_fix; fi; "$0" __doctor_fix ;;
        --help|-h|help) echo "Usage: tx5dr doctor [--fix]" ;;
        *) run_doctor ;;
    esac
}

cmd_ssl() {
    case "${1:-status}" in
        status) run_doctor | sed -n '/SSL/Ip' || true ;;
        renew) if [[ $EUID -ne 0 ]]; then exec sudo "$0" __ssl_renew; fi; renew_self_signed_cert; systemctl reload nginx 2>/dev/null || true ;;
        --help|-h|help) echo "Usage: tx5dr ssl [status|renew]" ;;
        *) log_error "Unknown ssl action: ${1:-}"; return 1 ;;
    esac
}

install_cuda() (
    local version tmp url file name
    if [[ ! -f "$CUDA_DIR/libonnxruntime.so.1" ]] || ! version=$(onnxruntime_version); then
        log_error "$(msg CUDA_RUNTIME)" >&2
        return 1
    fi

    # Stage beside the runtime so each file lands by rename, never as a partial copy.
    # The marker is written last: status reports "installed" only once all three exist.
    umask 022
    tmp=$(mktemp -d "$CUDA_DIR/.tx5dr-cuda.XXXXXXXX")
    trap 'rm -rf -- "$tmp"' EXIT

    url="https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.gpu.linux/$version/microsoft.ml.onnxruntime.gpu.linux.$version.nupkg"
    log_info "$(msg CUDA_DOWNLOAD "$version")"
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL -o "$tmp/ort.nupkg" "$url"
    elif command -v wget >/dev/null 2>&1; then
        wget -qO "$tmp/ort.nupkg" "$url"
    else
        log_error "$(msg CUDA_DOWNLOADER)" >&2
        return 1
    fi

    for file in "${CUDA_LIBS[@]}"; do
        name=${file##*/}
        if ! unzip -p "$tmp/ort.nupkg" "runtimes/linux-x64/native/$name" > "$tmp/$name" || [[ ! -s "$tmp/$name" ]]; then
            log_error "$(msg CUDA_EXTRACT "$name")" >&2
            return 1
        fi
    done
    for file in "${CUDA_LIBS[@]}"; do
        mv -f -- "$tmp/${file##*/}" "$file"
    done
    printf '%s\n' "$version" > "$CUDA_MARKER"
    systemctl try-restart tx5dr || true
    log_ok "$(msg CUDA_INSTALLED "$version")"
)

cmd_cuda() {
    local file version=""
    case "${1:-status}" in
        status)
            if [[ -s "$CUDA_MARKER" ]]; then version=$(<"$CUDA_MARKER"); fi
            for file in "${CUDA_LIBS[@]}"; do
                if [[ ! -s "$file" ]]; then version=""; fi
            done
            if [[ -n "$version" ]]; then echo "$(msg CUDA_INSTALLED "$version")"; else echo "$(msg CUDA_MISSING)"; fi
            if command -v nvidia-smi >/dev/null 2>&1; then echo "$(msg NVIDIA_SMI_FOUND)"; else echo "$(msg NVIDIA_SMI_MISSING)"; fi
            ;;
        install|remove)
            if [[ $EUID -ne 0 ]]; then exec sudo "$0" cuda "$1"; fi
            if [[ "$1" == install ]]; then
                install_cuda
            else
                remove_cuda_files
                systemctl try-restart tx5dr || true
                log_ok "$(msg CUDA_MISSING)"
            fi
            ;;
        --help|-h|help) echo "tx5dr cuda <install|remove|status>" ;;
        *) echo "tx5dr cuda <install|remove|status>" >&2; return 1 ;;
    esac
}

cmd_logs() {
    case "${1:-}" in
        --nginx) sudo tail -f /var/log/nginx/error.log ;;
        --all) sudo journalctl -u tx5dr -u nginx -f ;;
        *) journalctl -u tx5dr -f ;;
    esac
}

cmd_removed_realtime() {
    log_error "This legacy realtime command has been removed. Use rtc-data-audio with ws-compat fallback instead."
    return 1
}

cmd_help() {
    echo ""
    echo -e "${_BOLD}TX-5DR Digital Radio Server${_NC}"
    echo ""
    echo "Usage: tx5dr <command>"
    echo ""
    echo "Commands:"
    echo "  start    Start server and verify startup"
    echo "  stop     Stop server"
    echo "  restart  Restart server"
    echo "  status   Show service status dashboard"
    echo "  logs     Follow service logs (--nginx / --all)"
    echo "  token    Show admin token (--reset to regenerate)"
    echo "  update   Update selected channel (--channel release|nightly, --version VERSION, --yes, --allow-downgrade, --force)"
    echo "  doctor   Run full environment diagnostics (--fix to auto-repair)"
    echo "  ssl      Show SSL certificate status (renew to regenerate)"
    echo "  cuda     $(msg CUDA_HELP)"
    echo "  enable   Enable auto-start on boot"
    echo "  disable  Disable auto-start on boot"
    echo "  version  Show version"
    echo ""
}

case "${1:-help}" in
    start) cmd_start ;;
    stop) cmd_stop ;;
    restart) cmd_restart ;;
    status) cmd_status ;;
    token) cmd_token "${2:-}" ;;
    update) shift; cmd_update "$@" ;;
    doctor) cmd_doctor "${2:-}" ;;
    ssl) cmd_ssl "${2:-}" ;;
    cuda) cmd_cuda "${2:-}" ;;
    logs) cmd_logs "${2:-}" ;;
    __doctor_fix) cmd_doctor_fix_internal ;;
    __ssl_renew) renew_self_signed_cert; systemctl reload nginx 2>/dev/null || true ;;
    live""kit-creds|enable-live""kit|disable-live""kit|__rotate_live""kit_creds) cmd_removed_realtime ;;
    enable) sudo systemctl enable tx5dr; log_ok "TX-5DR enabled for auto-start on boot." ;;
    disable) sudo systemctl disable tx5dr; log_ok "TX-5DR disabled from auto-start." ;;
    version) [[ -f /usr/share/tx5dr/version ]] && cat /usr/share/tx5dr/version || echo "TX-5DR (version unknown)" ;;
    help|--help|-h|*) cmd_help ;;
esac
