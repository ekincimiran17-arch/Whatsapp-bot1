const { Client, LocalAuth } = require('whatsapp-web.js');
const express = require('express');
const qrcode = require('qrcode');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Bot state
let qrCodeData = null;
let isReady = false;
let clientInfo = null;
let groups = [];
let scheduledJobs = {};

// Config: mesaj görevleri { id, groupId, groupName, message, intervalMinutes, active }
let tasks = [];
let taskIdCounter = 1;

// WhatsApp Client
const client = new Client({
  authStrategy: new LocalAuth({ dataPath: './.wwebjs_auth' }),
  puppeteer: {
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--no-first-run',
      '--no-zygote',
      '--single-process',
      '--disable-gpu'
    ]
  }
});

client.on('qr', async (qr) => {
  console.log('QR Code oluşturuldu, tarayın...');
  qrCodeData = await qrcode.toDataURL(qr);
  isReady = false;
});

client.on('ready', async () => {
  console.log('WhatsApp bağlantısı hazır!');
  isReady = true;
  qrCodeData = null;
  clientInfo = client.info;

  // Grupları yükle
  const chats = await client.getChats();
  groups = chats
    .filter(c => c.isGroup)
    .map(c => ({ id: c.id._serialized, name: c.name }));

  console.log(`${groups.length} grup bulundu.`);

  // Mevcut aktif görevleri yeniden başlat
  tasks.filter(t => t.active).forEach(task => startJob(task));
});

client.on('disconnected', () => {
  console.log('WhatsApp bağlantısı kesildi.');
  isReady = false;
  Object.keys(scheduledJobs).forEach(id => {
    clearInterval(scheduledJobs[id]);
    delete scheduledJobs[id];
  });
});

client.on('auth_failure', () => {
  console.log('Kimlik doğrulama başarısız.');
  isReady = false;
});

function startJob(task) {
  if (scheduledJobs[task.id]) {
    clearInterval(scheduledJobs[task.id]);
  }
  const intervalMs = task.intervalMinutes * 60 * 1000;
  console.log(`Görev başlatıldı: "${task.groupName}" → her ${task.intervalMinutes} dakikada bir mesaj`);

  // İlk mesajı hemen gönder
  sendMessage(task);

  scheduledJobs[task.id] = setInterval(() => sendMessage(task), intervalMs);
}

function stopJob(taskId) {
  if (scheduledJobs[taskId]) {
    clearInterval(scheduledJobs[taskId]);
    delete scheduledJobs[taskId];
    console.log(`Görev durduruldu: ${taskId}`);
  }
}

async function sendMessage(task) {
  if (!isReady) return;
  try {
    await client.sendMessage(task.groupId, task.message);
    task.lastSent = new Date().toISOString();
    console.log(`✓ Mesaj gönderildi → ${task.groupName}: "${task.message.substring(0, 40)}..."`);
  } catch (err) {
    console.error(`✗ Mesaj gönderilemedi → ${task.groupName}:`, err.message);
  }
}

// ─── API ROUTES ─────────────────────────────────────────────

app.get('/api/status', (req, res) => {
  res.json({
    connected: isReady,
    qr: qrCodeData,
    phone: clientInfo ? clientInfo.wid.user : null,
    groups: groups
  });
});

app.get('/api/groups', (req, res) => {
  if (!isReady) return res.json({ error: 'Bağlı değil', groups: [] });
  res.json({ groups });
});

app.get('/api/tasks', (req, res) => {
  res.json({ tasks });
});

app.post('/api/tasks', (req, res) => {
  const { groupId, groupName, message, intervalMinutes } = req.body;

  if (!groupId || !message || !intervalMinutes) {
    return res.status(400).json({ error: 'Eksik bilgi: groupId, message, intervalMinutes gerekli' });
  }

  const task = {
    id: taskIdCounter++,
    groupId,
    groupName: groupName || groupId,
    message,
    intervalMinutes: parseInt(intervalMinutes),
    active: true,
    createdAt: new Date().toISOString(),
    lastSent: null
  };

  tasks.push(task);

  if (isReady) {
    startJob(task);
  }

  res.json({ success: true, task });
});

app.put('/api/tasks/:id', (req, res) => {
  const id = parseInt(req.params.id);
  const task = tasks.find(t => t.id === id);
  if (!task) return res.status(404).json({ error: 'Görev bulunamadı' });

  const { message, intervalMinutes, active } = req.body;

  if (message !== undefined) task.message = message;
  if (intervalMinutes !== undefined) task.intervalMinutes = parseInt(intervalMinutes);

  if (active !== undefined) {
    task.active = active;
    if (active && isReady) {
      startJob(task);
    } else {
      stopJob(task.id);
    }
  } else if (isReady && task.active) {
    // Mesaj veya interval değiştiyse yeniden başlat
    startJob(task);
  }

  res.json({ success: true, task });
});

app.delete('/api/tasks/:id', (req, res) => {
  const id = parseInt(req.params.id);
  const idx = tasks.findIndex(t => t.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Görev bulunamadı' });

  stopJob(id);
  tasks.splice(idx, 1);
  res.json({ success: true });
});

app.post('/api/send-now/:id', async (req, res) => {
  const id = parseInt(req.params.id);
  const task = tasks.find(t => t.id === id);
  if (!task) return res.status(404).json({ error: 'Görev bulunamadı' });
  if (!isReady) return res.status(400).json({ error: 'WhatsApp bağlı değil' });

  await sendMessage(task);
  res.json({ success: true });
});

// Health check için Render
app.get('/health', (req, res) => res.send('OK'));

// ─── BAŞLAT ─────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Web panel: http://localhost:${PORT}`);
  console.log('WhatsApp bağlanıyor...');
});

client.initialize();
