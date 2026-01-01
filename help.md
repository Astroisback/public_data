# Pariksh Yantra - Production Backend

## Overview

Production-ready backend server for automated answer sheet evaluation using Gemini AI.

---

## Quick Start

### Local Development
```bash
cd backend
npm install
npm run server
```

### Production Deployment
```bash
npm install
npm run server:prod
# or
npm run build && npm start
```

---

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/health` | Health check (uptime, status) |
| GET | `/status` | Current evaluation status |
| GET | `/exams/pending` | List exams awaiting evaluation |
| POST | `/evaluate` | Trigger evaluation for all pending exams |
| POST | `/evaluate/:examId` | Trigger evaluation for specific exam |

### Example Requests

```bash
# Health check
curl http://localhost:3001/health

# Get status
curl http://localhost:3001/status

# List pending exams
curl http://localhost:3001/exams/pending

# Trigger evaluation
curl -X POST http://localhost:3001/evaluate

# Evaluate specific exam
curl -X POST http://localhost:3001/evaluate/EXAM_ID_HERE
```

---

## VPS Deployment

### 1. Server Requirements
- Node.js 18+
- 2GB RAM minimum
- 10GB disk space for downloads

### 2. Setup Steps

```bash
# Clone or upload the backend folder
cd /opt/pariksh-yantra/backend

# Install dependencies
npm install

# Create logs directory
mkdir -p logs

# Set environment variables
cp .env.example .env
nano .env  # Edit with your values
```

### 3. Run with PM2

```bash
# Install PM2
npm install -g pm2

# Start the server
pm2 start "npm run server:prod" --name "evaluator"

# Auto-start on boot
pm2 startup
pm2 save

# View logs
pm2 logs evaluator

# Monitor
pm2 monit
```

### 4. Run with Systemd

Create `/etc/systemd/system/evaluator.service`:
```ini
[Unit]
Description=Pariksh Yantra Evaluator
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/pariksh-yantra/backend
ExecStart=/usr/bin/node --loader tsx src/server.ts
Restart=always
RestartSec=10
Environment=NODE_ENV=production
Environment=PORT=3001

[Install]
WantedBy=multi-user.target
```

Then:
```bash
sudo systemctl daemon-reload
sudo systemctl enable evaluator
sudo systemctl start evaluator
```

---

## Nginx Reverse Proxy

```nginx
server {
    listen 80;
    server_name evaluator.yourdomain.com;

    location / {
        proxy_pass http://localhost:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
        proxy_read_timeout 300s;
    }
}
```

---

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | Server port | 3001 |
| `LOG_LEVEL` | Logging level (debug/info/warn/error) | info |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | Path to Firebase service account JSON | - |
| `SUPABASE_URL` | Supabase project URL | - |
| `SUPABASE_ANON_KEY` | Supabase anonymous key | - |
| `GEMINI_API_KEY` | Google Gemini API key | - |
| `SUPABASE_BUCKET` | Storage bucket name | uploads |

---

## Logging

Logs are stored in `backend/logs/`:
- `combined.log` - All logs
- `error.log` - Errors only
- `evaluation.log` - Evaluation-specific logs

Logs are rotated at 5MB with 5 file retention.

---

## Triggering Evaluation

### From Frontend (webhook)
The frontend can call the API when exam status changes:
```typescript
fetch('https://evaluator.yourdomain.com/evaluate', {
    method: 'POST'
});
```

### Scheduled (cron)
```bash
# Every hour
0 * * * * curl -X POST http://localhost:3001/evaluate
```

### Manual
```bash
curl -X POST http://localhost:3001/evaluate
```

---

## Monitoring

### Health Check (for uptime monitoring)
```bash
curl http://localhost:3001/health
# Returns: {"status":"healthy","timestamp":"...","uptime":123}
```

### Status Check
```bash
curl http://localhost:3001/status
# Returns: {"isEvaluating":false,"currentExamId":null,"stats":{...}}
```

---

## Troubleshooting

### "Cannot find module"
```bash
npm install
```

### "ENOENT: no such file" for Firebase
Ensure the Firebase service account JSON is at the correct path in `.env`

### "Gemini API error"
- Check API key is valid
- Check quota limits
- Ensure PDFs are readable

### Evaluation stuck
```bash
# Check status
curl http://localhost:3001/status

# Check logs
tail -f logs/evaluation.log
```
