import { NextFunction, Request, Response } from "express";
import multer from "multer";
import { ApiError } from "../utils/ApiError";

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

/**
 * Accepts a single image in the "image" field, kept in memory so the
 * storage helper decides where it goes. The declared type is checked
 * here; the real type is checked from the file's bytes before saving.
 */
export const singleImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      callback(
        ApiError.unprocessable("Validation failed", { image: ["Upload a JPEG, PNG, WebP or GIF image"] })
      );
      return;
    }
    callback(null, true);
  },
}).single("image");

export const MAX_LOGO_BYTES = 1024 * 1024;

const ALLOWED_LOGO_TYPES = ["image/jpeg", "image/png", "image/webp"];

const logoMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_LOGO_BYTES, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!ALLOWED_LOGO_TYPES.includes(file.mimetype)) {
      callback(ApiError.unprocessable("Validation failed", { logo: ["Upload a PNG, JPEG or WebP image"] }));
      return;
    }
    callback(null, true);
  },
}).single("logo");

/** The company logo in the "logo" field: PNG, JPEG or WebP, at most 1 MB. Errors are reported on `logo`. */
export function singleLogoUpload(req: Request, res: Response, next: NextFunction) {
  logoMulter(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const message =
        err.code === "LIMIT_FILE_SIZE"
          ? "Logo must be 1 MB or smaller"
          : err.code === "LIMIT_UNEXPECTED_FILE"
            ? 'Send the file in a form field named "logo"'
            : err.message;
      next(ApiError.unprocessable("Validation failed", { logo: [message] }));
      return;
    }
    next(err);
  });
}
