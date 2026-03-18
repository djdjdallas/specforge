require('dotenv').config();
const express = require('express');
const { webhookHandler } = require('./webhook');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// Request logging middleware
app.use((req, res, next) => {
  const timestamp = new Date().toISOString();
  const eventType = req.headers['x-gitlab-event'] || 'N/A';
  console.log(`[${timestamp}] ${req.method} ${req.path} | GitLab Event: ${eventType}`);
  next();
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', agent: 'specforge' });
});

// GitLab webhook endpoint
app.post('/webhook', webhookHandler);

app.listen(PORT, () => {
  console.log(`SpecForge listening on port ${PORT}`);
});
