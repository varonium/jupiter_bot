#!/usr/bin/env bash
set -euo pipefail

# Contoh deploy di VPS dengan PM2
if ! command -v pm2 >/dev/null 2>&1; then
  echo "Installing pm2 globally..."
  npm i -g pm2
fi

echo "Installing dependencies..."
npm install --omit=dev

echo "Starting bot with PM2..."
pm2 start npm --name jupiter-bot -- run start
pm2 save
pm2 status

echo "Logs: pm2 logs jupiter-bot"