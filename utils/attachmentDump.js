import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';

import { supabase } from './supabase';

const MB = 1024 * 1024;
const IMAGE_MAX_BYTES = 10 * MB;
const PDF_MAX_BYTES = 10 * MB;
const TEXT_MAX_BYTES = MB;

const SUPPORTED_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'pdf',
  'txt',
  'doc',
  'docx',
]);

const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const PDF_MIME_TYPES = new Set(['application/pdf']);
const TEXT_MIME_TYPES = new Set(['text/plain']);
const DOC_MIME_TYPES = new Set([
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

function extensionFromName(name = '') {
  return String(name).split('.').pop()?.toLowerCase() ?? '';
}

function mimeFromExtension(extension) {
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'png') return 'image/png';
  if (extension === 'webp') return 'image/webp';
  if (extension === 'pdf') return 'application/pdf';
  if (extension === 'txt') return 'text/plain';
  if (extension === 'doc') return 'application/msword';
  if (extension === 'docx') {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return 'application/octet-stream';
}

function normalizeImageAsset(asset, source) {
  if (!asset?.uri) return null;
  const extension = extensionFromName(asset.fileName ?? asset.uri);
  return {
    uri: asset.uri,
    name: asset.fileName ?? `${source}-dump.${extension || 'jpg'}`,
    size: asset.fileSize ?? null,
    mimeType: asset.mimeType ?? mimeFromExtension(extension || 'jpg'),
    type: 'image',
    source,
  };
}

function normalizeDocumentAsset(asset) {
  if (!asset?.uri) return null;
  const extension = extensionFromName(asset.name ?? asset.uri);
  return {
    uri: asset.uri,
    name: asset.name ?? `attachment.${extension || 'file'}`,
    size: asset.size ?? null,
    mimeType: asset.mimeType ?? mimeFromExtension(extension),
    type: extension === 'pdf' ? 'pdf' : IMAGE_MIME_TYPES.has(asset.mimeType) ? 'image' : 'file',
    source: 'file',
  };
}

export async function pickImageFromCamera() {
  const result = await ImagePicker.launchCameraAsync({
    allowsEditing: false,
    quality: 0.85,
    mediaTypes: ImagePicker.MediaTypeOptions.Images,
  });

  if (result.canceled) {
    return { cancelled: true, file: null };
  }

  return { cancelled: false, file: normalizeImageAsset(result.assets?.[0], 'camera') };
}

export async function pickImageFromGallery() {
  const result = await ImagePicker.launchImageLibraryAsync({
    allowsEditing: false,
    quality: 0.9,
    mediaTypes: ImagePicker.MediaTypeOptions.Images,
  });

  if (result.canceled) {
    return { cancelled: true, file: null };
  }

  return { cancelled: false, file: normalizeImageAsset(result.assets?.[0], 'gallery') };
}

export async function pickFile() {
  const result = await DocumentPicker.getDocumentAsync({
    copyToCacheDirectory: true,
    multiple: false,
    type: [
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf',
      'text/plain',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
  });

  if (result.canceled) {
    return { cancelled: true, file: null };
  }

  return { cancelled: false, file: normalizeDocumentAsset(result.assets?.[0]) };
}

export function validateAttachment(file) {
  if (!file?.uri) {
    return { ok: false, reasonType: 'missing_file', message: 'Choose a file to analyze.' };
  }

  const extension = extensionFromName(file.name ?? file.uri);
  const mimeType = file.mimeType ?? mimeFromExtension(extension);
  const isImage = IMAGE_MIME_TYPES.has(mimeType) || ['jpg', 'jpeg', 'png', 'webp'].includes(extension);
  const isPdf = PDF_MIME_TYPES.has(mimeType) || extension === 'pdf';
  const isText = TEXT_MIME_TYPES.has(mimeType) || extension === 'txt';
  const isDoc = DOC_MIME_TYPES.has(mimeType) || extension === 'doc' || extension === 'docx';

  if (!SUPPORTED_EXTENSIONS.has(extension) && !isImage && !isPdf && !isText && !isDoc) {
    return {
      ok: false,
      reasonType: 'unsupported_type',
      message: "This file type isn't supported yet.",
    };
  }

  const size = Number(file.size ?? 0);
  if (size > 0) {
    if (isImage && size > IMAGE_MAX_BYTES) {
      return { ok: false, reasonType: 'too_large', message: 'Images must be 10MB or smaller.' };
    }
    if (isPdf && size > PDF_MAX_BYTES) {
      return { ok: false, reasonType: 'too_large', message: 'PDFs must be 10MB or smaller.' };
    }
    if (isText && size > TEXT_MAX_BYTES) {
      return { ok: false, reasonType: 'too_large', message: 'Text files must be 1MB or smaller.' };
    }
    if (isDoc && size > PDF_MAX_BYTES) {
      return { ok: false, reasonType: 'too_large', message: 'Documents must be 10MB or smaller.' };
    }
  }

  return {
    ok: true,
    file: {
      ...file,
      mimeType,
      extension,
      type: isImage ? 'image' : isPdf ? 'pdf' : isText ? 'text' : 'document',
    },
  };
}

export async function analyzeAttachmentForTasks(file, userId) {
  const validation = validateAttachment(file);
  if (!validation.ok) {
    return validation;
  }

  try {
    const { data, error } = await supabase.functions.invoke('analyze-attachment-dump', {
      body: {
        file_url: validation.file.uri,
        file_type: validation.file.mimeType,
        user_id: userId,
        source: validation.file.source,
      },
    });

    if (error) {
      throw error;
    }

    if (!data || data?.status === 'not_implemented') {
      return {
        ok: false,
        reasonType: 'backend_unavailable',
        message: "Attachment analysis isn't connected yet.",
      };
    }

    return { ok: true, result: data };
  } catch (error) {
    if (__DEV__) {
      console.warn('[attachment-dump] analysis failed:', error?.message ?? error);
    }

    const message = String(error?.message ?? '').toLowerCase().includes('network')
      ? 'Attachment analysis needs internet.'
      : "Attachment analysis isn't connected yet.";

    return {
      ok: false,
      reasonType: message.includes('internet') ? 'offline' : 'backend_unavailable',
      message,
    };
  }
}

export function mapAttachmentResultToTaskDrafts(result) {
  if (!result?.can_extract_tasks || !Array.isArray(result.tasks)) {
    return [];
  }

  return result.tasks
    .filter((task) => String(task?.title ?? '').trim())
    .map((task, index) => {
      const importance = task.importance ?? 'a_lot';
      return {
        id: `attachment-${Date.now()}-${index}`,
        selected: true,
        title: String(task.title).trim(),
        category: task.category ?? 'focus',
        importance,
        difficulty: importance === 'critical' ? '5' : importance === 'a_lot' ? '3' : '1',
        estimated_minutes: task.estimated_minutes ?? null,
        preferred_time: task.preferred_time ?? 'anytime',
        due_date: task.due_date ?? null,
        due_time: task.due_time ?? null,
        confidence: task.confidence ?? null,
      };
    });
}

export function getFileSizeBucket(size) {
  const bytes = Number(size ?? 0);
  if (!bytes) return 'unknown';
  if (bytes < MB) return 'under_1mb';
  if (bytes < 5 * MB) return '1_5mb';
  if (bytes <= 10 * MB) return '5_10mb';
  return 'over_10mb';
}
