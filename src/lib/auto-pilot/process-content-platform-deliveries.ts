import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { publishFolderFacebookDelivery } from "@/lib/facebook/publish-folder-delivery";
import { publishInstagramContent } from "@/lib/instagram/publish-content";
import { publishYouTubeContent } from "@/lib/youtube/publish-content";

type ClaimedDelivery = {
  id:string; user_id:string; content_id:string; social_account_id:string;
  caption:string|null; title:string|null; description:string|null;
  claim_token:string; attempts:number;
};

export async function processContentPlatformDeliveries({
  supabase, batchSize = 3,
}: {supabase:SupabaseClient; batchSize?:number}) {
  const {data: claimed,error} = await supabase.rpc(
    "claim_due_content_platform_deliveries",
    {p_batch_size:Math.min(Math.max(batchSize,1),10),p_lease_seconds:300},
  );
  if (error) throw new Error(`Could not claim due deliveries: ${error.message}`);

  const summary = {claimed:0,published:0,failed:0,uncertain:0,errors:[] as string[]};
  for (const delivery of (claimed ?? []) as ClaimedDelivery[]) {
    summary.claimed++;
    try {
      const [{data:account,error:accountError},{data:content,error:contentError}] = await Promise.all([
        supabase.from("social_accounts").select("platform,is_connected")
          .eq("id",delivery.social_account_id).eq("user_id",delivery.user_id).maybeSingle(),
        supabase.from("content").select("title,description,media_type,media_path")
          .eq("id",delivery.content_id).eq("user_id",delivery.user_id).maybeSingle(),
      ]);
      if (accountError || contentError || !account || !content) {
        throw new Error("Could not verify the destination account and original media.");
      }
      if (!account.is_connected) throw new Error("The destination social account is disconnected.");
      const caption = (delivery.caption || "").trim();
      if (!caption) throw new Error("Delivery has no generated caption.");

      let platformPostId:string;
      if (account.platform === "facebook") {
        const result = await publishFolderFacebookDelivery({
          supabase,userId:delivery.user_id,contentId:delivery.content_id,
          socialAccountId:delivery.social_account_id,caption,
        });
        platformPostId = result.postId;
      } else if (account.platform === "instagram") {
        const result = await publishInstagramContent({
          supabase,userId:delivery.user_id,contentId:delivery.content_id,
          socialAccountId:delivery.social_account_id,caption,
        });
        platformPostId = result.postId;
      } else if (account.platform === "youtube") {
        if (content.media_type !== "video") throw new Error("YouTube accepts video deliveries only.");
        const result = await publishYouTubeContent({
          supabase,userId:delivery.user_id,contentId:delivery.content_id,
          socialAccountId:delivery.social_account_id,
          title:delivery.title || content.title || "BGameWorld video",
          description:delivery.description || caption,
          privacyStatus:"private",
        });
        platformPostId = result.videoId;
      } else {
        throw new Error("Unsupported destination platform.");
      }

      const {data:updated,error:updateError} = await supabase.from("content_platform_deliveries")
        .update({status:"published",platform_post_id:platformPostId,published_at:new Date().toISOString(),
          claim_token:null,claim_expires_at:null,last_error:null,updated_at:new Date().toISOString()})
        .eq("id",delivery.id).eq("status","processing").eq("claim_token",delivery.claim_token)
        .select("id").maybeSingle();
      if (updateError || !updated) {
        throw Object.assign(new Error("Platform accepted the post, but delivery ownership/status could not be finalized. Reconcile before retrying."),{uncertain:true});
      }
      const {error:historyError} = await supabase.from("content_platform_delivery_history").insert({
        delivery_id:delivery.id,user_id:delivery.user_id,event:"published",attempt_number:delivery.attempts,
        details:{platform_post_id:platformPostId},
      });
      if (historyError) console.error("Could not write published delivery history:",historyError);
      summary.published++;
    } catch (error) {
      const uncertain = Boolean(error && typeof error === "object" && "uncertain" in error && error.uncertain);
      const message = error instanceof Error ? error.message : "Unknown publishing error";
      const nextStatus = uncertain ? "uncertain" : "failed";
      const {data:updated,error:updateError} = await supabase.from("content_platform_deliveries")
        .update({status:nextStatus,last_error:message.slice(0,1500),claim_token:null,claim_expires_at:null,updated_at:new Date().toISOString()})
        .eq("id",delivery.id).eq("status","processing").eq("claim_token",delivery.claim_token)
        .select("id").maybeSingle();
      if (updateError || !updated) summary.errors.push(`Delivery ${delivery.id}: status update failed: ${updateError?.message || "claim lost"}`);
      else {
        const {error:historyError} = await supabase.from("content_platform_delivery_history").insert({
          delivery_id:delivery.id,user_id:delivery.user_id,event:uncertain?"marked_uncertain":"failed",
          attempt_number:delivery.attempts,details:{message:message.slice(0,1500)},
        });
        if (historyError) console.error("Could not write delivery failure history:",historyError);
        if (uncertain) summary.uncertain++; else summary.failed++;
      }
      summary.errors.push(`Delivery ${delivery.id}: ${message}`);
    }
  }
  return summary;
}
