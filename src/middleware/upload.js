const multer = require('multer');
const path = require('path');
const fs = require('fs');

// Media root inside the backend folder
const mediaRoot = path.resolve(__dirname, '..', '..', 'media');

function createStorage(subfolder) {
  return multer.diskStorage({
    destination: (req, file, cb) => {
      const now = new Date();
      const year = now.getFullYear();
      const month = String(now.getMonth() + 1).padStart(2, '0');
      const dir = path.join(mediaRoot, subfolder, String(year), month);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      cb(null, uniqueSuffix + path.extname(file.originalname));
    },
  });
}

const imageFilter = (req, file, cb) => {
  const allowedTypes = /jpeg|jpg|png|gif|webp|svg/;
  const ext = allowedTypes.test(path.extname(file.originalname).toLowerCase());
  const mime = allowedTypes.test(file.mimetype.split('/')[1]);
  if (ext || mime) {
    cb(null, true);
  } else {
    cb(new Error('Only image files are allowed'), false);
  }
};

const uploadProductImage = multer({ storage: createStorage('products'), fileFilter: imageFilter, limits: { fileSize: 10 * 1024 * 1024 } });
const uploadCategoryImage = multer({ storage: createStorage('categories'), fileFilter: imageFilter, limits: { fileSize: 10 * 1024 * 1024 } });
const uploadBrandLogo = multer({ storage: createStorage('brands'), fileFilter: imageFilter, limits: { fileSize: 10 * 1024 * 1024 } });
const uploadBannerImage = multer({ storage: createStorage('banners'), fileFilter: imageFilter, limits: { fileSize: 10 * 1024 * 1024 } });

/**
 * Converts an absolute file path to a relative media URL
 */
function filePathToUrl(filePath) {
  if (!filePath) return null;
  const relative = path.relative(mediaRoot, filePath).replace(/\\/g, '/');
  return `/media/${relative}`;
}

module.exports = {
  uploadProductImage,
  uploadCategoryImage,
  uploadBrandLogo,
  uploadBannerImage,
  filePathToUrl,
  mediaRoot,
};
