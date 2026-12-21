const express = require('express');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const UPLOAD_PASSWORD = process.env.UPLOAD_PASSWORD || 'baoboi123';
const BASE_FOLDER = (process.env.CLOUDINARY_FOLDER || 'baoboi-album').trim();

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

app.use(express.json({ limit: '2mb' }));

function isVideoFile(input) {
  if (!input) return false;
  if (typeof input === 'object') {
    const mime = String(input.mimetype || '').toLowerCase();
    const name = String(input.originalname || '').toLowerCase();
    return mime.startsWith('video/') || /\.(mp4|mov|m4v|webm|3gp)$/i.test(name);
  }
  const str = String(input).toLowerCase();
  return /\/video\/upload\//i.test(str) || /\.(mp4|mov|m4v|webm|3gp)(\?|$)/i.test(str);
}

function isHeicFile(file) {
  if (!file) return false;
  const mime = String(file.mimetype || '').toLowerCase();
  const name = String(file.originalname || '').toLowerCase();
  return mime.includes('heic') || mime.includes('heif') || /\.(heic|heif)$/i.test(name);
}

function extractPublicIdFromUrl(url) {
  if (!url) return '';
  const match = String(url).match(/\/upload\/(?:v\d+\/)?(.+?)\.[a-zA-Z0-9]+(?:\?.*)?$/);
  return match && match[1] ? match[1] : '';
}

function parseContext(rawContext) {
  const result = {};
  if (!rawContext) return result;

  if (typeof rawContext === 'object' && rawContext.custom) {
    return rawContext.custom;
  }

  const str = typeof rawContext === 'string' ? rawContext : JSON.stringify(rawContext);
  str.split('|').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx > -1) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      result[k] = v;
    }
  });
  return result;
}

function belongsToAlbum(item) {
  if (!BASE_FOLDER) return true;
  const target = BASE_FOLDER.toLowerCase();
  const pubId = String(item.public_id || '').toLowerCase();
  const assetFolder = String(item.asset_folder || '').toLowerCase();
  const folder = String(item.folder || '').toLowerCase();

  return (
    pubId.startsWith(`${target}/`) ||
    pubId === target ||
    assetFolder === target ||
    assetFolder.startsWith(`${target}/`) ||
    folder === target ||
    folder.startsWith(`${target}/`)
  );
}

function uploadBufferToCloudinary(buffer, folder, contextStr, isVideo = false, forceJpg = false) {
  return new Promise((resolve, reject) => {
    const options = {
      folder,
      resource_type: 'auto',
      context: contextStr
    };

    if (!isVideo && forceJpg) {
      options.format = 'jpg';
    }

    const stream = cloudinary.uploader.upload_stream(options, (error, result) => {
      if (error) return reject(error);
      resolve(result);
    });

    stream.on('error', (err) => reject(err));
    stream.end(buffer);
  });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024,
    files: 15
  },
  fileFilter: (req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    const name = String(file.originalname || '').toLowerCase();
    const okImage = mime.startsWith('image/') || /\.(heic|heif|jpg|jpeg|png|webp|gif)$/i.test(name);
    const okVideo = mime.startsWith('video/') || /\.(mp4|mov|m4v|webm|3gp)$/i.test(name);
    if (okImage || okVideo) return cb(null, true);
    cb(new Error('Chỉ hỗ trợ file ảnh (.jpg, .png, .heic...) hoặc video (.mp4, .mov...).'));
  }
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/photos', async (req, res) => {
  try {
    const daysMap = {};

    async function fetchByType(resourceType) {
      let nextCursor;
      do {
        const resp = await cloudinary.api.resources({
          type: 'upload',
          resource_type: resourceType,
          max_results: 200,
          context: true,
          next_cursor: nextCursor
        });

        for (const item of resp.resources || []) {
          if (!belongsToAlbum(item)) continue;

          const ctx = parseContext(item.context);
          const dateKey =
            (ctx.date && /^\d{4}-\d{2}-\d{2}$/.test(ctx.date) ? ctx.date : null) ||
            (item.created_at ? item.created_at.slice(0, 10) : null);
          if (!dateKey) continue;

          if (!daysMap[dateKey]) {
            daysMap[dateKey] = [];
          }

          daysMap[dateKey].push({
            id: item.public_id,
            public_id: item.public_id,
            url: item.secure_url,
            type: resourceType,
            kid: ctx.kid || 'both',
            note: ctx.note || '',
            created_at: item.created_at
          });
        }

        nextCursor = resp.next_cursor;
      } while (nextCursor);
    }

    await fetchByType('image');
    try {
      await fetchByType('video');
    } catch (videoErr) {
      console.warn('Fetch video resources warning:', videoErr.message);
    }

    Object.keys(daysMap).forEach((dateKey) => {
      daysMap[dateKey].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    });

    res.json({ days: daysMap });
  } catch (err) {
    console.error('GET /api/photos error:', err);
    res.status(500).json({ error: 'Không tải được danh sách ảnh/video từ Cloudinary.' });
  }
});

app.post('/api/upload', (req, res) => {
  upload.array('photos', 15)(req, res, async (multerErr) => {
    if (multerErr) {
      const msg =
        multerErr.code === 'LIMIT_FILE_SIZE'
          ? 'File vượt quá giới hạn 50MB.'
          : multerErr.message || 'Lỗi đọc file tải lên.';
      return res.status(400).json({ error: msg });
    }

    try {
      const password = String(req.body?.password || '');
      if (password !== UPLOAD_PASSWORD) {
        return res.status(401).json({ error: 'Mật khẩu đăng ảnh/video không đúng.' });
      }

      const date = String(req.body?.date || '').trim();
      const kid = ['bao', 'boi', 'both'].includes(req.body?.kid) ? req.body.kid : 'both';
      const note = String(req.body?.note || '').trim();

      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ error: 'Ngày không hợp lệ (định dạng YYYY-MM-DD).' });
      }

      const files = req.files || [];
      if (!files.length) {
        return res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 ảnh hoặc video.' });
      }

      const safeNote = note.replace(/[|=]/g, ' ').slice(0, 200);
      const contextStr = `date=${date}|kid=${kid}|note=${safeNote}`;
      const folderName = BASE_FOLDER ? `${BASE_FOLDER}/${date.slice(0, 7)}` : date.slice(0, 7);

      const uploadedItems = [];
      for (const file of files) {
        const videoItem = isVideoFile(file);
        const forceJpg = !videoItem && isHeicFile(file);

        const uploaded = await uploadBufferToCloudinary(
          file.buffer,
          folderName,
          contextStr,
          videoItem,
          forceJpg
        );

        uploadedItems.push({
          id: uploaded.public_id,
          public_id: uploaded.public_id,
          url: uploaded.secure_url,
          type: uploaded.resource_type || (videoItem ? 'video' : 'image'),
          kid,
          note,
          created_at: uploaded.created_at || new Date().toISOString()
        });
      }

      res.json({ ok: true, items: uploadedItems });
    } catch (err) {
      console.error('POST /api/upload error:', err);
      res.status(500).json({
        error: err?.message || 'Tải lên Cloudinary thất bại. Thử lại với file nhỏ hơn hoặc đổi định dạng.'
      });
    }
  });
});

app.delete('/api/photos', async (req, res) => {
  try {
    const password = String(req.body?.password || '');
    if (password !== UPLOAD_PASSWORD) {
      return res.status(401).json({ error: 'Mật khẩu không đúng.' });
    }

    const publicId = String(req.body?.public_id || '').trim() || extractPublicIdFromUrl(req.body?.url);
    if (!publicId) {
      return res.status(400).json({ error: 'Thiếu public_id hoặc url để xóa.' });
    }

    const resourceType =
      req.body?.type === 'video' || isVideoFile(req.body?.url) ? 'video' : 'image';

    const destroyRes = await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      invalidate: true
    });

    res.json({ ok: true, result: destroyRes });
  } catch (err) {
    console.error('DELETE /api/photos error:', err);
    res.status(500).json({ error: 'Không xóa được file trên Cloudinary.' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
