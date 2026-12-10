# Global Chat

A free, no-login chat room. Username only, no cookies, no IP storage.

## Files
- server.js          the chat server
- package.json       tells Render which packages to install
- public/index.html  the chat page

## Deploy on Render
- Build Command: npm install
- Start Command: node server.js
- Environment variable ADMIN_PASSWORD = your secret password

## Optional
- DATA_FILE = /data/chat.json (needs a paid Render disk) keeps reserved names and the remembered admin device across restarts.

## Admin commands (after typing /admin your-password)
/kick /mute /unmute /clear /say /banword /unbanword /words /users /names /delname /revokeadmin
Only you: /hide /unhide /hidden
