const express = require('express');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15MB / ảnh
    files: 30
  }
});

function extractPublicIdFromUrl(url) {
  if (!url) return '';
  const match = String(url).match(/\/upload\/(?:v\d+\/)?(.+)\.[a-zA-Z0-9]+(?:\?.*)?$/);
  return match && match[1] ? match[1] : '';
}

function uploadBufferToCloudinary(buffer, folder, contextStr) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: 'auto',
        format: 'jpg',
        context: contextStr
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );
    stream.end(buffer);
  });
}

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/photos', async (req, res) => {
  try {
    const result = await cloudinary.api.resources({
      type: 'upload',
      prefix: 'baoboi/',
      max_results: 300,
      context: true
    });

    const grouped = {};

    for (const item of result.resources || []) {
      const folderMatch = item.public_id.match(/^baoboi\/(\d{4}-\d{2}-\d{2})/);
      const custom = item.context?.custom || {};
      const day = custom.date || (folderMatch ? folderMatch[1] : item.created_at.slice(0, 10));

      if (!grouped[day]) {
        grouped[day] = { date: day, note: '', photos: [] };
      }

      if (custom.note && !grouped[day].note) {
        grouped[day].note = custom.note;
      }

      const photoId =
        custom.id ||
        crypto.createHash('md5').update(item.public_id).digest('hex');

      grouped[day].photos.push({
        id: photoId,
        public_id: item.public_id,
        url: item.secure_url || item.url,
        kid: custom.kid || 'all',
        note: custom.note || ''
      });
    }

    const sortedList = Object.values(grouped).sort((a, b) => b.date.localeCompare(a.date));
    return res.json(sortedList);
  } catch (err) {
    console.error('GET /api/photos error:', err);
    return res.status(500).json({ error: 'Không tải được danh sách ảnh' });
  }
});

app.post('/api/upload', upload.array('photos', 30), async (req, res) => {
  try {
    const { date, kid, note, password } = req.body || {};

    if (!process.env.UPLOAD_PASSWORD || password !== process.env.UPLOAD_PASSWORD) {
      return res.status(401).json({ error: 'Mật khẩu không đúng' });
    }

    const files = req.files || [];
    if (!files.length) {
      return res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 ảnh' });
    }

    const safeDate =
      date && /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? date
        : new Date().toISOString().slice(0, 10);
    const safeKid = ['all', 'be1', 'be2'].includes(kid) ? kid : 'all';
    const safeNote = String(note || '').trim();
    const folder = `baoboi/${safeDate}`;

    const uploadedItems = [];

    for (const file of files) {
      const photoId = crypto.randomBytes(16).toString('hex');
      const contextParts = [
        `date=${safeDate}`,
        `kid=${safeKid}`,
        `id=${photoId}`
      ];
      if (safeNote) {
        contextParts.push(`note=${safeNote.replace(/[|=]/g, ' ')}`);
      }

      const uploaded = await uploadBufferToCloudinary(
        file.buffer,
        folder,
        contextParts.join('|')
      );

      uploadedItems.push({
        id: photoId,
        public_id: uploaded.public_id,
        url: uploaded.secure_url,
        kid: safeKid,
        note: safeNote
      });
    }

    return res.json({
      success: true,
      date: safeDate,
      count: uploadedItems.length,
      photos: uploadedItems
    });
  } catch (err) {
    console.error('POST /api/upload error:', err);
    return res.status(500).json({ error: err.message || 'Lỗi tải ảnh lên Cloudinary' });
  }
});

app.delete('/api/photos', async (req, res) => {
  try {
    const { id, public_id, url, password } = req.body || {};

    if (!process.env.UPLOAD_PASSWORD || password !== process.env.UPLOAD_PASSWORD) {
      return res.status(401).json({ error: 'Mật khẩu không đúng' });
    }

    let targetPublicId = public_id || extractPublicIdFromUrl(url);

    if (!targetPublicId && id) {
      const result = await cloudinary.api.resources({
        type: 'upload',
        prefix: 'baoboi/',
        max_results: 300,
        context: true
      });

      const found = (result.resources || []).find((r) => {
        const customId = r.context?.custom?.id;
        const md5Id = crypto.createHash('md5').update(r.public_id).digest('hex');
        return (
          r.public_id === id ||
          r.public_id.endsWith('/' + id) ||
          customId === id ||
          md5Id === id
        );
      });

      if (found) {
        targetPublicId = found.public_id;
      }
    }

    if (!targetPublicId) {
      return res.status(404).json({ error: 'Không tìm thấy ảnh cần xóa' });
    }

    const destroyRes = await cloudinary.uploader.destroy(targetPublicId, {
      invalidate: true
    });

    if (destroyRes.result !== 'ok' && destroyRes.result !== 'not found') {
      return res.status(500).json({ error: 'Không thể xóa ảnh trên Cloudinary' });
    }

    return res.json({ success: true, deleted: targetPublicId });
  } catch (err) {
    console.error('DELETE /api/photos error:', err);
    return res.status(500).json({ error: err.message || 'Lỗi máy chủ khi xóa ảnh' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
