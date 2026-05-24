import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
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
]);

const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const PDF_MIME_TYPES = new Set(['application/pdf']);
const TEXT_MIME_TYPES = new Set(['text/plain']);
const DOC_MIME_TYPES = new Set([
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const DAY_MAP = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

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
    base64: asset.base64 ?? null,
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
  if (__DEV__) {
    if (__DEV__) console.log('[attachment] opening camera');
  }
  const result = await ImagePicker.launchCameraAsync({
    allowsEditing: false,
    quality: 0.85,
    base64: false,
    mediaTypes: ['images'],
  });

  if (__DEV__) {
    if (__DEV__) console.log('[attachment] camera result canceled', result.canceled === true);
  }

  if (result.canceled) {
    return { cancelled: true, file: null };
  }

  return { cancelled: false, file: normalizeImageAsset(result.assets?.[0], 'camera') };
}

export async function pickImageFromGallery() {
  if (__DEV__) {
    if (__DEV__) console.log('[attachment] opening image library');
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    allowsEditing: false,
    quality: 0.9,
    base64: false,
    mediaTypes: ['images'],
    legacy: true,
  });

  if (__DEV__) {
    if (__DEV__) console.log('[attachment] gallery result canceled', result.canceled === true);
    if (__DEV__) console.log('[attachment] image picker result', {
      canceled: result.canceled === true,
      assetCount: Array.isArray(result.assets) ? result.assets.length : 0,
    });
  }

  if (result.canceled) {
    return { cancelled: true, file: null };
  }

  return { cancelled: false, file: normalizeImageAsset(result.assets?.[0], 'gallery') };
}

export async function pickFile() {
  if (__DEV__) {
    if (__DEV__) console.log('[attachment] opening document picker');
  }
  const result = await DocumentPicker.getDocumentAsync({
    copyToCacheDirectory: true,
    multiple: false,
    type: [
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf',
      'text/plain',
    ],
  });

  if (__DEV__) {
    if (__DEV__) console.log('[attachment] document result canceled', result.canceled === true);
    if (__DEV__) console.log('[attachment] document picker result', {
      canceled: result.canceled === true,
      assetCount: Array.isArray(result.assets) ? result.assets.length : 0,
    });
  }

  if (result.canceled) {
    return { cancelled: true, file: null };
  }

  return { cancelled: false, file: normalizeDocumentAsset(result.assets?.[0]) };
}

export function validateAttachment(file) {
  if (__DEV__) {
    if (__DEV__) console.log('[attachment] validate start', {
      hasFile: Boolean(file),
      source: file?.source ?? null,
      fileType: file?.mimeType ?? null,
    });
  }

  if (!file?.uri) {
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] validation result', { ok: false, error_type: 'missing_file' });
    }
    return { ok: false, reasonType: 'missing_file', message: 'Choose a file to analyze.' };
  }

  const extension = extensionFromName(file.name ?? file.uri);
  const mimeType = file.mimeType ?? mimeFromExtension(extension);
  const isImage = IMAGE_MIME_TYPES.has(mimeType) || ['jpg', 'jpeg', 'png', 'webp'].includes(extension);
  const isPdf = PDF_MIME_TYPES.has(mimeType) || extension === 'pdf';
  const isText = TEXT_MIME_TYPES.has(mimeType) || extension === 'txt';
  const isDoc = DOC_MIME_TYPES.has(mimeType) || extension === 'doc' || extension === 'docx';

  if (isDoc) {
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] validation result', { ok: false, error_type: 'unsupported_file' });
    }
    return {
      ok: false,
      reasonType: 'unsupported_file',
      message: "This file type isn't supported yet.",
    };
  }

  if (!SUPPORTED_EXTENSIONS.has(extension) && !isImage && !isPdf && !isText) {
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] validation result', { ok: false, error_type: 'unsupported_file' });
    }
    return {
      ok: false,
      reasonType: 'unsupported_file',
      message: "This file type isn't supported yet.",
    };
  }

  const size = Number(file.size ?? 0);
  if (size > 0) {
    if (isImage && size > IMAGE_MAX_BYTES) {
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] validation result', { ok: false, error_type: 'file_too_large' });
      }
      return { ok: false, reasonType: 'file_too_large', message: 'This file is too large to analyze.' };
    }
    if (isPdf && size > PDF_MAX_BYTES) {
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] validation result', { ok: false, error_type: 'file_too_large' });
      }
      return { ok: false, reasonType: 'file_too_large', message: 'This file is too large to analyze.' };
    }
    if (isText && size > TEXT_MAX_BYTES) {
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] validation result', { ok: false, error_type: 'file_too_large' });
      }
      return { ok: false, reasonType: 'file_too_large', message: 'This file is too large to analyze.' };
    }
  }

  if (__DEV__) {
    if (__DEV__) console.log('[attachment] validation result', { ok: true, error_type: null });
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

export function getAttachmentKind(file) {
  const validation = validateAttachment(file);
  if (!validation.ok) return null;
  return validation.file.type;
}

export async function prepareAttachmentForUpload(file) {
  const validation = validateAttachment(file);
  if (!validation.ok) {
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] validation result', {
        ok: false,
        error_type: validation.reasonType,
      });
    }
    return validation;
  }

  const attachment = validation.file;
  if (__DEV__) {
    if (__DEV__) console.log('[attachment] preparing payload');
  }

  if (attachment.type === 'pdf') {
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] payload ready', {
        file_type: attachment.mimeType,
        has_base64: false,
        has_text: false,
      });
    }
    return {
      ok: true,
      payload: {
        file_type: attachment.mimeType,
        file_name: attachment.name,
        source: attachment.source,
      },
      file: attachment,
    };
  }

  try {
    const nativeFile = new File(attachment.uri);
    if (attachment.type === 'image') {
      const fileBase64 = attachment.base64 || (await nativeFile.base64());
      if (!fileBase64) {
        if (__DEV__) {
          if (__DEV__) console.log('[attachment] validation result', { ok: false, error_type: 'invalid_image' });
        }
        return {
          ok: false,
          reasonType: 'invalid_image',
          message: 'Could not read that image. Try another one.',
        };
      }
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] payload ready', {
          file_type: attachment.mimeType,
          has_base64: true,
          has_text: false,
        });
      }
      return {
        ok: true,
        payload: {
          file_base64: fileBase64,
          file_type: attachment.mimeType,
          file_name: attachment.name,
          source: attachment.source,
        },
        file: attachment,
      };
    }

    if (attachment.type === 'text') {
      const fileText = (await nativeFile.text()).slice(0, 12000);
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] payload ready', {
          file_type: attachment.mimeType,
          has_base64: false,
          has_text: Boolean(fileText),
        });
      }
      return {
        ok: true,
        payload: {
          file_text: fileText,
          file_type: attachment.mimeType,
          file_name: attachment.name,
          source: attachment.source,
        },
        file: attachment,
      };
    }

    if (__DEV__) {
      if (__DEV__) console.log('[attachment] validation result', { ok: false, error_type: 'unsupported_file' });
    }
    return {
      ok: false,
      reasonType: 'unsupported_file',
      message: "This file type isn't supported yet.",
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[attachment-dump] prepare failed:', error?.message ?? error);
    }
    return {
      ok: false,
      reasonType: attachment.type === 'image' ? 'invalid_image' : 'file_read_failed',
      message: 'Could not read that file. Try another one.',
    };
  }
}

export async function analyzeAttachmentForTasks(file, userId, isPremiumUser = true) {
  const validation = validateAttachment(file);
  if (!validation.ok) {
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] validation result', {
        ok: false,
        error_type: validation.reasonType,
      });
    }
    return validation;
  }

  try {
    const prepared = await prepareAttachmentForUpload(validation.file);
    if (!prepared.ok) {
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] validation result', {
          ok: false,
          error_type: prepared.reasonType,
        });
      }
      return prepared;
    }

    if (__DEV__) {
      if (__DEV__) console.log('[attachment] invoke analyze-attachment-dump');
      if (__DEV__) console.log('[attachment] invoking analyze-attachment-dump');
    }

    const { data, error } = await supabase.functions.invoke('analyze-attachment-dump', {
      body: {
        ...prepared.payload,
        user_id: userId,
        is_premium: isPremiumUser === true,
        source: validation.file.source,
      },
    });

    if (__DEV__) {
      if (__DEV__) console.log('[attachment] invoke returned', {
        hasData: Boolean(data),
        hasError: Boolean(error),
        errorMessage: error?.message ?? null,
      });
    }

    if (error) {
      throw error;
    }

    if (!data?.ok && data?.success !== true) {
      return {
        ok: false,
        reasonType: data?.error_type ?? data?.reason_type ?? 'backend_unavailable',
        message: data?.message ?? "Attachment analysis isn't available right now.",
      };
    }

    return { ok: true, result: data };
  } catch (error) {
    if (__DEV__) {
      console.warn('[attachment-dump] analysis failed:', error?.message ?? error);
    }

    const message = String(error?.message ?? '').toLowerCase().includes('network')
      ? 'Attachment analysis needs internet.'
      : "Attachment analysis isn't available right now.";

    return {
      ok: false,
      reasonType: message.includes('internet') ? 'offline' : 'backend_unavailable',
      message,
    };
  }
}

export function mapAttachmentResultToTaskDrafts(result) {
  return mapAttachmentResultToReviewDrafts(result).tasks;
}

function normalizeImportance(value) {
  if (value === 'high' || value === 'critical') return 'critical';
  if (value === 'low' || value === 'kinda') return 'kinda';
  return 'a_lot';
}

function normalizeDays(days) {
  if (!Array.isArray(days)) return null;
  const mapped = days
    .map((day) => (typeof day === 'number' ? day : DAY_MAP[String(day).toLowerCase()]))
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  return mapped.length ? [...new Set(mapped)] : null;
}

export function mapAttachmentResultToReviewDrafts(result) {
  if (!result?.can_extract_items && !result?.can_extract_tasks) {
    return { tasks: [], rhythms: [] };
  }

  const tasks = Array.isArray(result.tasks)
    ? result.tasks
        .filter((task) => String(task?.title ?? '').trim())
        .map((task, index) => {
          const importance = normalizeImportance(task.importance);
          return {
            id: `attachment-task-${Date.now()}-${index}`,
            selected: true,
            title: String(task.title).trim(),
            category: task.category ?? 'focus',
            importance,
            difficulty: importance === 'critical' ? '5' : importance === 'a_lot' ? '3' : '1',
            estimated_minutes: task.estimated_minutes ?? null,
            preferred_time: task.preferred_time ?? 'anytime',
            due_date: task.due_date ?? null,
            due_time: task.due_time ?? task.due_time_hint ?? null,
            confidence: task.confidence ?? null,
          };
        })
    : [];

  const rhythms = Array.isArray(result.rhythms)
    ? result.rhythms
        .filter((rhythm) => String(rhythm?.title ?? '').trim())
        .map((rhythm, index) => ({
          id: `attachment-rhythm-${Date.now()}-${index}`,
          selected: true,
          expanded: false,
          title: String(rhythm.title).trim(),
          frequency: rhythm.frequency ?? 'daily',
          scheduling_style: rhythm.scheduling_style ?? 'flexible',
          fixed_days: normalizeDays(rhythm.fixed_days),
          preferred_days: normalizeDays(rhythm.preferred_days),
          fixed_dates: Array.isArray(rhythm.fixed_dates) ? rhythm.fixed_dates : null,
          target_frequency_count: rhythm.target_frequency_count ?? null,
          target_frequency_unit: rhythm.target_frequency_unit ?? null,
          preferred_time: rhythm.preferred_time ?? 'anytime',
          scheduled_time: rhythm.scheduled_time ?? null,
          estimated_minutes: rhythm.estimated_minutes ?? null,
          auto_surface: rhythm.auto_surface !== false,
          needs_breakdown: rhythm.needs_breakdown === true,
          confidence: rhythm.confidence ?? null,
        }))
    : [];

  return { tasks, rhythms };
}

export function getFileSizeBucket(size) {
  const bytes = Number(size ?? 0);
  if (!bytes) return 'unknown';
  if (bytes < MB) return 'under_1mb';
  if (bytes < 5 * MB) return '1_5mb';
  if (bytes <= 10 * MB) return '5_10mb';
  return 'over_10mb';
}
