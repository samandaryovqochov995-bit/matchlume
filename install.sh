#!/usr/bin/env bash
# Matchlume — one-command server installer for Ubuntu 22.04 / 24.04 / 26.04
# Usage (as root):  bash install.sh
set -euo pipefail

REPO="https://github.com/samandaryovqochov995-bit/matchlume.git"
APP_DIR="/opt/matchlume"
APP_USER="matchlume"

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mXATO: %s\033[0m\n' "$*"; exit 1; }
[ "$(id -u)" -eq 0 ] || die "Skriptni root sifatida ishga tushiring."

say "Ma'lumotlarni kiriting (Enter bosib davom eting)"
read -r -p "Better Stack server nomi [matchlume]: " NAME </dev/tty || true
NAME="${NAME:-matchlume}"
PUBLIC="$NAME.onbetterstack.com"          # Cloudflare orqali (Proxied) — foydalanuvchilar shu manzilga kiradi
DIRECT="$NAME-direct.onbetterstack.com"   # to'g'ridan-to'g'ri server IP'siga (DNS only) — SSL sertifikat shu nomga olinadi
read -r -s -p "API-Sports kaliti (yozganingiz ko'rinmaydi; hozircha bo'lmasa bo'sh qoldiring): " APIKEY </dev/tty || true
echo
read -r -p "Email (SSL sertifikat ogohlantirishlari uchun): " EMAIL </dev/tty || true

say "1/7 Tizimni yangilash va kerakli dasturlar"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get upgrade -y
apt-get install -y curl git nginx ufw fail2ban ca-certificates xz-utils unattended-upgrades sqlite3
dpkg-reconfigure -f noninteractive unattended-upgrades || true

say "2/7 Node.js 22 o'rnatish (rasmiy nodejs.org arxividan, SHA-256 tekshiruvi bilan)"
case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64|arm64) ARCH=arm64 ;; *) die "Noma'lum protsessor: $(uname -m)" ;; esac
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  BASE="https://nodejs.org/dist/latest-v22.x"
  SUMS="$(curl -fsSL "$BASE/SHASUMS256.txt")"
  FILE="$(printf '%s\n' "$SUMS" | grep -o "node-v22[^ ]*-linux-$ARCH.tar.xz" | head -1)"
  [ -n "$FILE" ] || die "Node.js arxivi topilmadi"
  curl -fsSL "$BASE/$FILE" -o "/tmp/$FILE"
  (cd /tmp && printf '%s\n' "$SUMS" | grep " $FILE\$" | sha256sum -c -) || die "Node.js arxivi tekshiruvdan o'tmadi"
  tar -xJf "/tmp/$FILE" -C /usr/local --strip-components=1
  rm -f "/tmp/$FILE"
fi
node -v

say "3/7 Sayt fayllarini yuklab olish"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
if [ -d "$APP_DIR/.git" ]; then git -C "$APP_DIR" pull --ff-only; else git clone --depth 1 "$REPO" "$APP_DIR"; fi
mkdir -p "$APP_DIR/data"

say "4/7 Sozlamalar (.env)"
ENV="$APP_DIR/.env"
if [ ! -f "$ENV" ]; then
  cat > "$ENV" <<EOF
PORT=8080
HOST=127.0.0.1
TRUST_PROXY=1
COOKIE_SECURE=1
SESSION_SECRET=$(head -c 48 /dev/urandom | base64 | tr -d '\n/+=')
APISPORTS_KEY=${APIKEY}
SCORES_TTL=600
THESPORTSDB_KEY=123
NEWS_FEEDS=ESPN|https://www.espn.com/espn/rss/news,Sky Sports|https://www.skysports.com/rss/12040
EOF
elif [ -n "${APIKEY}" ]; then
  sed -i "s|^APISPORTS_KEY=.*|APISPORTS_KEY=${APIKEY}|" "$ENV"
fi
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
chmod 600 "$ENV"; chmod 700 "$APP_DIR/data"

say "5/7 Avtomatik ishga tushish (systemd)"
cat > /etc/systemd/system/matchlume.service <<EOF
[Unit]
Description=Matchlume
After=network-online.target
Wants=network-online.target
[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/local/bin/node --disable-warning=ExperimentalWarning server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$APP_DIR/data
CapabilityBoundingSet=
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now matchlume
systemctl restart matchlume

say "6/7 Nginx, Cloudflare real IP va xavfsizlik devori"
mkdir -p /var/www/certbot
# Cloudflare orqali kelgan so'rovlarda haqiqiy foydalanuvchi IP'sini olish (rate limit to'g'ri ishlashi uchun)
{
  for ip in $(curl -fsSL https://www.cloudflare.com/ips-v4) $(curl -fsSL https://www.cloudflare.com/ips-v6); do echo "set_real_ip_from $ip;"; done
  echo "real_ip_header CF-Connecting-IP;"
} > /etc/nginx/conf.d/cloudflare-realip.conf
PROXY='
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 1h;'
write_nginx() {
  {
    echo "server {
  listen 80 default_server;
  listen [::]:80 default_server;
  server_name $PUBLIC $DIRECT _;
  server_tokens off;
  client_max_body_size 32k;
  location /.well-known/acme-challenge/ { root /var/www/certbot; }
  location / {$PROXY
  }
}"
    if [ -f "/etc/letsencrypt/live/$DIRECT/fullchain.pem" ]; then
      echo "server {
  listen 443 ssl default_server;
  listen [::]:443 ssl default_server;
  server_name $PUBLIC $DIRECT _;
  server_tokens off;
  client_max_body_size 32k;
  ssl_certificate /etc/letsencrypt/live/$DIRECT/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/$DIRECT/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;
  location / {$PROXY
  }
}"
    fi
  } > /etc/nginx/sites-available/matchlume
}
write_nginx
rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/matchlume /etc/nginx/sites-enabled/matchlume
nginx -t && systemctl reload nginx
ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
ufw --force enable
systemctl enable --now fail2ban

say "7/7 HTTPS sertifikat ($DIRECT)"
apt-get install -y certbot
if [ -n "${EMAIL}" ]; then MAILARG=(-m "$EMAIL"); else MAILARG=(--register-unsafely-without-email); fi
if certbot certonly --webroot -w /var/www/certbot -d "$DIRECT" --non-interactive --agree-tos "${MAILARG[@]}" --deploy-hook "systemctl reload nginx"; then
  write_nginx && nginx -t && systemctl reload nginx
  echo "Sertifikat o'rnatildi."
else
  echo "Sertifikat olinmadi (sayt baribir Cloudflare orqali HTTPS bilan ishlaydi). Keyin qayta urinish: bash /opt/matchlume/install.sh"
fi

# update helper
cat > /usr/local/bin/matchlume-update <<'EOF'
#!/usr/bin/env bash
set -e
git -C /opt/matchlume pull --ff-only
chown -R matchlume:matchlume /opt/matchlume
systemctl restart matchlume
echo "Yangilandi."
EOF
chmod +x /usr/local/bin/matchlume-update

sleep 2
if curl -fsS http://127.0.0.1:8080/api/config >/dev/null; then
  say "TAYYOR! Sayt ishlayapti."
  echo "Manzil: https://$PUBLIC   (server IP: $(hostname -I | awk '{print $1}'))"
  echo "Keyinchalik yangilash uchun buyruq: matchlume-update"
  echo "API kalitini o'zgartirish: nano /opt/matchlume/.env  keyin  systemctl restart matchlume"
else
  echo "Sayt ishga tushmadi. Sababini ko'rish: journalctl -u matchlume -n 50 --no-pager"
fi
