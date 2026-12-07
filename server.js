require('dotenv').config();
const express = require('express');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const UPLOAD_PASSWORD = process.env.UPLOAD_PASSWORD || '123456';

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/photos', async (req, res) => {
  try {
    const result = await cloudinary.api.resources({
      type: 'upload',
      prefix: 'baoboi/',
      max_results: 300,
      context: true,
    });

    const grouped = {};

    for (const item of result.resources || []) {
      const folderMatch = item.public_id.match(/^baoboi\/(\d{4}-\d{2}-\d{2})\//);
      const custom = item.context?.custom || {};
      const day = custom.date || (folderMatch ? folderMatch[1] : item.created_at.slice(0, 10));

      if (!grouped[day]) {
        grouped[day] = { date: day, note: '', photos: [] };
      }
      if (custom.note && !grouped[day].note) {
        grouped[day].note = custom.note;
      }

      grouped[day].photos.push({
        id: item.asset_id,
        url: item.secure_url,
        kid: custom.kid || 'all',
        note: custom.note || '',
      });
    }

    const days = Object.values(grouped).sort((a, b) => b.date.localeCompare(a.date));
    res.json(days);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Không tải được ảnh. Kiểm tra lại cấu hình Cloudinary.' });
  }
});

app.post('/api/upload', upload.array('photos', 30), async (req, res) => {
  try {
    const password = (req.body.password || '').trim();
    if (!password || password !== UPLOAD_PASSWORD) {
      return res.status(401).json({ error: 'Sai mật khẩu upload!' });
    }

    const files = req.files || [];
    if (!files.length) {
      return res.status(400).json({ error: 'Bạn chưa chọn ảnh nào.' });
    }

    const day = (req.body.date || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, '');
    const kid = (req.body.kid || 'all').replace(/[^a-z0-9_-]/gi, '');
    const note = (req.body.note || '').replace(/[|=]/g, ' ').trim().slice(0, 200);

    const uploaded = await Promise.all(
      files.map(
        (file) =>
          new Promise((resolve, reject) => {
            const ctx = [`date=${day}`, `kid=${kid}`];
            if (note) ctx.push(`note=${note}`);

            const stream = cloudinary.uploader.upload_stream(
              {
                folder: `baoboi/${day}`,
                context: ctx.join('|'),
                resource_type: 'image',
              },
              (error, result) => {
                if (error) return reject(error);
                resolve(result);
              }
            );
            stream.end(file.buffer);
          })
      )
    );

    res.json({ ok: true, count: uploaded.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Lỗi tải ảnh lên Cloudinary.' });
  }
});

app.listen(PORT, () => {
  console.log(`Album 2 Bé đang chạy tại: http://localhost:${PORT}`);
});
