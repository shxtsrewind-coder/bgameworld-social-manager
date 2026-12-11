import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const TARGET_PAGE_ID = "4973fa53-a389-4e22-a95b-8450473f113a";
const TARGET_CATEGORY = "Stanford Prison 2";
const TARGET_FILES = Array.from(
  { length: 15 },
  (_, index) => `Short${String(index + 1).padStart(2, "0")}.mp4`
);

export async function POST() {
  try {
    const userClient = await createClient();
    const { data: { user }, error: authError } = await userClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
    }

    const admin = createAdminClient();
    const { data: category, error: categoryError } = await admin
      .from("content_categories")
      .select("id")
      .eq("user_id", user.id)
      .eq("name", TARGET_CATEGORY)
      .maybeSingle();

    if (categoryError) throw categoryError;
    if (!category) {
      return NextResponse.json({ success: true, deleted: 0, storageObjectsRemoved: 0, categoryDeleted: false, alreadyCleaned: true });
    }

    const { data: records, error: recordsError } = await admin
      .from("content")
      .select("id, media_path, source_filename, status, social_account_id")
      .eq("user_id", user.id)
      .eq("social_account_id", TARGET_PAGE_ID)
      .eq("category_id", category.id)
      .in("source_filename", TARGET_FILES);

    if (recordsError) throw recordsError;

    const validRecords = (records || []).filter((record) =>
      TARGET_FILES.includes(record.source_filename) &&
      record.status === "draft" &&
      record.social_account_id === TARGET_PAGE_ID &&
      typeof record.media_path === "string" &&
      record.media_path.startsWith(`${user.id}/${TARGET_PAGE_ID}/Stanford_Prison_2/`)
    );
    const filenames = validRecords.map((record) => record.source_filename);
    if (validRecords.length !== (records || []).length || new Set(filenames).size !== filenames.length) {
      return NextResponse.json({ error: "Safety check stopped deletion: found an unexpected record or duplicate filename.", found: records?.length || 0 }, { status: 409 });
    }

    let storageObjectsRemoved = 0;
    let deleted = 0;

    if (validRecords.length > 0) {
      const recordIds = validRecords.map((record) => record.id);
      const { count: queueReferences, error: queueError } = await admin
        .from("publishing_queue")
        .select("id", { count: "exact", head: true })
        .in("content_id", recordIds);

      if (queueError) throw queueError;
      if ((queueReferences || 0) > 0) {
        return NextResponse.json({ error: "Deletion stopped because one or more files are in the publishing queue." }, { status: 409 });
      }

      const storagePaths = validRecords.map((record) => record.media_path);
      const { error: storageError } = await admin.storage.from("bgameworld-media").remove(storagePaths);
      if (storageError) throw storageError;
      storageObjectsRemoved = storagePaths.length;

      const { data: deletedRecords, error: deleteRecordsError } = await admin
        .from("content")
        .delete()
        .eq("user_id", user.id)
        .eq("social_account_id", TARGET_PAGE_ID)
        .eq("category_id", category.id)
        .in("id", recordIds)
        .select("id");

      if (deleteRecordsError) {
        console.error("Test media database cleanup failed:", deleteRecordsError);
        return NextResponse.json({ error: "Storage files were removed, but database cleanup failed. You can safely retry this cleanup." }, { status: 500 });
      }
      if ((deletedRecords || []).length !== recordIds.length) {
        return NextResponse.json({ error: "Storage cleanup completed, but not all database records were removed. You can safely retry." }, { status: 500 });
      }
      deleted = deletedRecords.length;
    }

    // Delete the campaign folder only when it is empty; never cascade-delete
    // any other content that may have been assigned to this category.
    const { count: remainingContent, error: remainingError } = await admin
      .from("content")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .eq("category_id", category.id);

    if (remainingError) throw remainingError;
    if ((remainingContent || 0) > 0) {
      return NextResponse.json({
        success: true,
        deleted,
        storageObjectsRemoved,
        categoryDeleted: false,
        warning: "The test videos were cleaned up, but the category still contains other content and was left in place.",
      });
    }

    const { data: deletedCategory, error: deleteCategoryError } = await admin
      .from("content_categories")
      .delete()
      .eq("id", category.id)
      .eq("user_id", user.id)
      .eq("name", TARGET_CATEGORY)
      .select("id");

    if (deleteCategoryError) throw deleteCategoryError;

    return NextResponse.json({
      success: true,
      deleted,
      storageObjectsRemoved,
      categoryDeleted: (deletedCategory || []).length === 1,
      alreadyCleaned: deleted === 0,
    });
  } catch (error) {
    console.error("Test media cleanup failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not remove the test videos." }, { status: 500 });
  }
}
