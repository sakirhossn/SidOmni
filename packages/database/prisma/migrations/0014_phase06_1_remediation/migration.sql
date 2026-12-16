-- Phase 06.1: Allow virtual-kit physical component expansion in pick_list_items
ALTER TABLE "public"."pick_list_items"
  DROP CONSTRAINT IF EXISTS "pick_list_items_org_pl_item_key";

ALTER TABLE "public"."pick_list_items"
  ADD CONSTRAINT "pick_list_items_org_pl_item_var_key"
  UNIQUE ("organization_id", "pick_list_id", "order_item_id", "variant_id");
