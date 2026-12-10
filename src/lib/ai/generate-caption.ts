
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

const BUCKET = "bgameworld-media";

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const MAX_VIDEO_SIZE = 50 * 1024 * 1024;

const IMAGE_MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
};

const VIDEO_MIME_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4v: "video/mp4",
};

function getExtension(path: string): string {
  return path.split(".").pop()?.toLowerCase() || "";
}

function removeLinks(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|www\.)[^)]+\)/gi, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\bwww\.\S+/gi, "")
    .replace(/\b[\w.-]+\.(?:com|net|org|io|co|tv|me|app|info|biz|ng|uk|us)(?:\/\S*)?/gi, "")
    .replace(/\s+([,.!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function getCategoryInstructions(categoryName: string): string {
  const category = categoryName.toLowerCase();

  if (category.includes("mr bean")) {
    return `
This content belongs to the Mr Bean category.

Write a funny, playful, entertaining caption that captures the comedy,
awkwardness, expressions, or amusing situation shown in the media.

Make it feel natural and engaging. You may use light humour.
Do not invent events or details that are not visible.
`;
  }

  if (category.includes("puzzle")) {
    return `
This content belongs to the Puzzle category.

Write an intriguing, curiosity-driven caption that encourages people
to examine the image or video and participate in the challenge.

You may ask a short question or invite viewers to find the answer.
Do not reveal an answer unless it is clearly provided in the media.
`;
  }

  return `
Write a natural, engaging caption appropriate for the content.
Make it relevant to what is actually visible in the media.
`;
}

function buildPrompt(categoryName: string, mediaType: string): string {
  return `
You are the social media caption writer for BGameWorld.

Analyze the attached ${mediaType} carefully and write ONE engaging
Facebook caption based on its actual content.

${getCategoryInstructions(categoryName)}

STRICT RULES:

- Return only the caption. Do not explain your reasoning.
- Never include links, URLs, website addresses, or link placeholders.
- Do not include promotional links or calls to visit external websites.
- Do not invent names, facts, events, or details.
- Keep the caption concise, natural, and conversational.
- Avoid generic AI-sounding phrases.
- Use emojis only when they genuinely improve the caption.
- Do not add hashtags unless they are genuinely relevant.
- Do not mention that you are an AI.
- Do not describe the media as an image or video unless necessary.

Write a caption that makes someone want to engage with this post.
`;
}

async function uploadVideoToGemini(
  apiKey: string,
  buffer: Buffer,
  mimeType: string,
  displayName: string,
): Promise<{ name: string; uri: string }> {
  const startResponse = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${apiKey}`,
    {
      method: "POST",
      headers: {
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(buffer.length),
        "X-Goog-Upload-Header-Content-Type": mimeType,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        file: {
          display_name: displayName,
        },
      }),
    },
  );

  if (!startResponse.ok) {
    const error = await startResponse.text();
    throw new Error("Gemini could not initialize the video upload.");
  }

  const uploadUrl = startResponse.headers.get("x-goog-upload-url");

  if (!uploadUrl) {
    throw new Error("Gemini did not return a video upload URL.");
  }

  const uploadResponse = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(buffer.length),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
      "Content-Type": mimeType,
    },
    body: new Uint8Array(buffer),
  });

  if (!uploadResponse.ok) {
    const error = await uploadResponse.text();
    throw new Error("Gemini could not complete the video upload.");
  }

  const result = await uploadResponse.json();

  const name = result.file?.name;
  const uri = result.file?.uri;

  if (!name || !uri) {
    // Gemini may have created a file even if its response was incomplete.
    if (name) await deleteGeminiFile(apiKey, name);
    throw new Error("Gemini returned an invalid video file response.");
  }

  try {
    for (let attempt = 0; attempt < 30; attempt++) {
      const statusResponse = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/${name}?key=${apiKey}`,
      );

      if (!statusResponse.ok) {
        throw new Error("Gemini video processing status could not be checked.");
      }

      const statusResult = await statusResponse.json();
      const state = statusResult.state;

      if (state === "ACTIVE") {
        return { name, uri };
      }

      if (state === "FAILED") {
        throw new Error("Gemini could not process the uploaded video.");
      }

      await new Promise((resolve) => setTimeout(resolve, 2000));
    }

    throw new Error("Gemini video processing timed out.");
  } catch (error) {
    // The caller cannot clean up until this function returns the file name.
    await deleteGeminiFile(apiKey, name);
    throw error;
  }
}

async function deleteGeminiFile(
  apiKey: string,
  fileName: string,
): Promise<void> {
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${apiKey}`,
      {
        method: "DELETE",
      },
    );

    if (!response.ok) {
      console.error(
        "Gemini temporary file cleanup failed with status:",
        response.status,
      );
    }
  } catch (error) {
    console.error("Gemini temporary file cleanup failed:", error);
  }
}

export async function generateCaption({
  supabase,
  userId,
  contentId,
}: {
  supabase: SupabaseClient;
  userId: string;
  contentId: string;
}): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  // Retrieve the user's content record.
  const { data: content, error: contentError } = await supabase
    .from("content")
    .select("id, user_id, category_id, title, media_type, media_path")
    .eq("id", contentId)
    .eq("user_id", userId)
    .single();

  if (contentError || !content) {
    throw new Error(
      "Content not found or you do not have permission to access it.",
    );
  }

  if (!content.media_path) {
    throw new Error("This content does not have a media file.");
  }

  if (!["image", "video"].includes(content.media_type)) {
    throw new Error("Only image and video content can generate captions.");
  }

  // Retrieve the authoritative category from the database.
  let categoryName = "General";

  if (content.category_id) {
    const { data: category, error: categoryError } = await supabase
      .from("content_categories")
      .select("name")
      .eq("id", content.category_id)
      .maybeSingle();

    if (categoryError) {
      throw new Error("Could not retrieve the content category.");
    }

    categoryName = category?.name || "General";
  }

  const extension = getExtension(content.media_path);

  const mimeType =
    content.media_type === "image"
      ? IMAGE_MIME_TYPES[extension]
      : VIDEO_MIME_TYPES[extension];

  if (!mimeType) {
    throw new Error(
      `Unsupported ${content.media_type} format: ${extension}`,
    );
  }

  // Download the original media from Supabase Storage.
  const { data: mediaBlob, error: downloadError } = await supabase.storage
    .from(BUCKET)
    .download(content.media_path);

  if (downloadError || !mediaBlob) {
    throw new Error(
      "Could not download the selected media from storage.",
    );
  }

  const maxSize =
    content.media_type === "image" ? MAX_IMAGE_SIZE : MAX_VIDEO_SIZE;

  if (mediaBlob.size > maxSize) {
    throw new Error(
      `Media exceeds the ${
        content.media_type === "image" ? "10MB image" : "50MB video"
      } size limit.`,
    );
  }

  const buffer = Buffer.from(await mediaBlob.arrayBuffer());

  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

  let temporaryFileName: string | null = null;

  try {
    const prompt = buildPrompt(categoryName, content.media_type);

    let parts: Array<Record<string, unknown>>;

    if (content.media_type === "image") {
      parts = [
        { text: prompt },
        {
          inline_data: {
            mime_type: mimeType,
            data: buffer.toString("base64"),
          },
        },
      ];
    } else {
      const uploadedFile = await uploadVideoToGemini(
        apiKey,
        buffer,
        mimeType,
        `bgameworld-${contentId}`,
      );

      temporaryFileName = uploadedFile.name;

      parts = [
        { text: prompt },
        {
          file_data: {
            mime_type: mimeType,
            file_uri: uploadedFile.uri,
          },
        },
      ];
    }

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts,
            },
          ],
          generationConfig: {
            temperature: 0.8,
            maxOutputTokens: 250,
          },
        }),
      },
    );

    if (!response.ok) {
      const error = await response.text();
      throw new Error("Gemini could not generate a caption for this media.");
    }

    const result = await response.json();

    const rawCaption = result.candidates?.[0]?.content?.parts
      ?.map((part: { text?: string }) => part.text || "")
      .join("\n")
      .trim();

    if (!rawCaption) {
      throw new Error("Gemini returned an empty caption.");
    }

    const caption = removeLinks(rawCaption);

    if (!caption) {
      throw new Error(
        "The generated caption was empty after removing links.",
      );
    }

    return caption;
  } finally {
    if (temporaryFileName) {
      await deleteGeminiFile(apiKey, temporaryFileName);
    }
  }
}