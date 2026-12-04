variable "project_id" {
  type        = string
  description = "GCP project id"
  default     = "home-food-513806"
}

variable "region" {
  type        = string
  description = "Primary region (Mumbai for TN)"
  default     = "asia-south1"
}

variable "name_prefix" {
  type        = string
  description = "Resource name prefix"
  default     = "localmeals"
}

variable "db_tier" {
  type        = string
  description = "Cloud SQL machine tier (ENTERPRISE edition). db-f1-micro is shared-core with no SLA and ~25 connections — use db-g1-small or db-custom-1-3840 for production launch."
  default     = "db-f1-micro"
}

variable "db_max_connections" {
  type        = number
  description = "Postgres max_connections for the chosen tier (f1-micro ≈ 25, g1-small ≈ 50, custom-1-3840 ≈ 100). Must match Cloud SQL — the connection-budget check fails plan when api/worker pools exceed 80% of this value."
  # Default assumes g1-small-class headroom so lean pools plan; set 25 explicitly on f1-micro (and lower pools) or plan fails.
  default = 50
  validation {
    condition     = var.db_max_connections >= 10
    error_message = "db_max_connections must be >= 10."
  }
}

variable "db_availability_type" {
  type        = string
  description = "ZONAL (single zone) or REGIONAL (HA standby + automatic failover)"
  default     = "ZONAL"
  validation {
    condition     = contains(["ZONAL", "REGIONAL"], var.db_availability_type)
    error_message = "db_availability_type must be ZONAL or REGIONAL."
  }
}

variable "db_pitr_enabled" {
  type        = bool
  description = "Enable point-in-time recovery (WAL archiving) on Cloud SQL"
  default     = true
}

variable "db_log_retention_days" {
  type        = number
  description = "Days of transaction logs kept for PITR (1-7 on ENTERPRISE). Solo default 3."
  default     = 3
  validation {
    condition     = var.db_log_retention_days >= 1 && var.db_log_retention_days <= 7
    error_message = "db_log_retention_days must be 1-7 on ENTERPRISE edition."
  }
}

variable "db_backup_retained_count" {
  type        = number
  description = "Number of automated daily backups to keep (solo lean: 7)"
  default     = 7
}

variable "db_query_insights_enabled" {
  type        = bool
  description = "Cloud SQL Query Insights (tiny storage/overhead). Off for solo."
  default     = false
}

variable "db_disk_size_gb" {
  type    = number
  default = 10
}

variable "vpc_connector_enabled" {
  type        = bool
  description = "Create the Serverless VPC Access connector and attach API/worker (only needed for private-IP resources)"
  default     = false
}

variable "vpc_connector_range" {
  type        = string
  description = "CIDR for Serverless VPC Access connector"
  default     = "10.8.0.0/28"
}

variable "enable_apis" {
  type        = bool
  description = "Manage project service enablement via Terraform"
  default     = true
}

variable "create_cloud_run" {
  type        = bool
  description = "Create Cloud Run services (needs images first)"
  default     = false
}

variable "api_image" {
  type    = string
  default = ""
}

variable "worker_image" {
  type    = string
  default = ""
}

variable "web_image" {
  type    = string
  default = ""
}

variable "web_public_api_url" {
  type        = string
  description = "NEXT_PUBLIC_API_URL baked into web (set when deploying web)"
  default     = ""
}

variable "mock_payments" {
  type        = bool
  description = "When false, API uses live Razorpay (Payment Links + refunds + Route transfers)"
  default     = true
}

variable "razorpay_route_enabled" {
  type        = bool
  description = "When true, EOD transfers to cook Route linked accounts (acc_…). Keep false while RBI/PA-blocked."
  default     = false
}

variable "mock_whatsapp" {
  type        = bool
  description = "When false, API/worker use Meta Cloud API"
  default     = true
}

variable "mock_logistics" {
  type        = bool
  description = "Use the in-memory logistics provider for local/staging demonstrations"
  default     = false
}

variable "logistics_provider" {
  type        = string
  description = "unconfigured, shadowfax, or http"
  default     = "unconfigured"
}

variable "logistics_api_base_url" {
  type        = string
  description = "Base URL for a custom logistics gateway"
  default     = ""
}

variable "logistics_quote_path" {
  type        = string
  description = "Custom gateway quote endpoint"
  default     = "/v1/quotes"
}

variable "logistics_create_path" {
  type        = string
  description = "Custom gateway shipment-creation endpoint"
  default     = "/v1/shipments"
}

variable "logistics_get_path" {
  type        = string
  description = "Custom gateway shipment-status endpoint"
  default     = "/v1/shipments"
}

variable "logistics_cancel_path" {
  type        = string
  description = "Custom gateway shipment-cancellation endpoint"
  default     = "/v1/shipments"
}

variable "shadowfax_base_url" {
  type        = string
  description = "Optional Shadowfax base URL; leave empty for environment defaults"
  default     = ""
}

variable "shadowfax_default_city" {
  type        = string
  description = "Default city used in Shadowfax order payloads"
  default     = "Chennai"
}

variable "mock_auth" {
  type        = bool
  description = "When false, phone OTP is enforced (dev OTP disabled)"
  default     = true
}

variable "auth_enforce" {
  type        = bool
  description = "When true, admin ops routes require Bearer auth (kitchen mutators always require auth)"
  default     = true
}

variable "admin_mobiles" {
  type        = string
  description = "Comma-separated admin mobiles for AUTH (initial Secret Manager value)"
  default     = "+919900000001"
}

variable "whatsapp_api_version" {
  type    = string
  default = "v21.0"
}

variable "web_origin" {
  type        = string
  description = "Public web origin for Razorpay payment-link callbacks / CORS"
  default     = ""
}

variable "worker_min_instances" {
  type        = number
  description = "Poll mode only. Push mode forces min 0. Staging sleep: 0."
  default     = 0
}

variable "api_min_instances" {
  type        = number
  description = "Keep 0 for solo cost (scale to zero)"
  default     = 0
}

variable "web_min_instances" {
  type        = number
  description = "Keep 0 for solo cost (scale to zero)"
  default     = 0
}

variable "api_max_instances" {
  type    = number
  default = 3
}

variable "web_max_instances" {
  type    = number
  default = 3
}

variable "worker_max_instances" {
  type    = number
  default = 2
}

variable "db_disk_autoresize_limit_gb" {
  type        = number
  description = "Cap Cloud SQL disk growth (solo launch)"
  default     = 20
}

variable "create_pubsub" {
  type        = bool
  description = "Create Pub/Sub topics (unused while worker polls DB outbox). Off for solo."
  default     = false
}

variable "solo_kitchen_slug" {
  type        = string
  description = "Temporary single-kitchen launch slug (empty = multi-cook). Sets SOLO_KITCHEN_SLUG on API/web."
  default     = "csk-homemade-delights"
}

variable "uploads_nearline_days" {
  type        = number
  description = "Move uploads objects to Nearline after N days (0 = disable)"
  default     = 30
}

variable "uploads_delete_days" {
  type        = number
  description = "Delete uploads objects after N days (0 = never). Concern photos age out; raise if menus must live forever."
  default     = 180
}

variable "artifact_keep_versions" {
  type        = number
  description = "Artifact Registry: keep this many recent image versions per package"
  default     = 3
}

variable "artifact_delete_older_than_days" {
  type        = number
  description = "Artifact Registry: delete images older than N days"
  default     = 14
}

variable "run_cpu" {
  type        = string
  description = "Cloud Run vCPU for api/web/worker (0.5 is enough for solo lunch pin)"
  default     = "0.5"
  validation {
    condition     = contains(["0.08", "0.16", "0.25", "0.5", "1", "2", "4", "6", "8"], var.run_cpu)
    error_message = "run_cpu must be a Cloud Run-supported value (e.g. 0.5 or 1)."
  }
}

variable "db_pool_max_api" {
  type        = number
  description = "API postgres.js pool size (Cloud SQL f1-micro)"
  default     = 5
}

variable "db_pool_max_worker" {
  type        = number
  description = "Worker postgres.js pool size"
  default     = 2
}

variable "outbox_poll_ms" {
  type        = number
  description = "Worker outbox poll interval (higher = less CPU on always-on worker)"
  default     = 5000
}

variable "scheduler_oidc_enabled" {
  type        = bool
  description = "Attach Google OIDC (run SA) to Scheduler → API jobs. API verifies when INTERNAL_OIDC_AUDIENCE is set."
  default     = true
}

variable "scheduler_send_internal_token" {
  type        = bool
  description = "Also send X-Internal-Token on Scheduler jobs (migration dual-auth). Set false after OIDC-only cut-over."
  default     = true
}

variable "create_scheduler" {
  type        = bool
  description = "Create cut-off + EOD Cloud Scheduler jobs (needs api_url, web_public_api_url, api_custom_domain, or create_cloud_run + api_image)"
  default     = true
}

variable "api_service_name" {
  type        = string
  description = "Cloud Run API service name (for 5xx / latency alerts when create_cloud_run=false)"
  default     = "localmeals-api"
}

variable "web_service_name" {
  type        = string
  description = "Cloud Run web service name (dashboard / filters)"
  default     = "localmeals-web"
}

variable "worker_service_name" {
  type        = string
  description = "Cloud Run worker service name (dashboard / filters)"
  default     = "localmeals-worker"
}

variable "api_url" {
  type        = string
  description = "Public API base URL (https://…) for uptime checks + Scheduler when Cloud Run is not TF-managed"
  default     = ""
}

variable "web_url" {
  type        = string
  description = "Public web base URL (https://…) for uptime checks when Cloud Run is not TF-managed"
  default     = ""
}

variable "worker_url" {
  type        = string
  description = "Worker base URL (https://…) for push subscription + drain Scheduler when Cloud Run is not TF-managed"
  default     = ""
}

variable "alert_channels_extra" {
  type        = list(string)
  description = "Extra Monitoring notification channel IDs (SMS / PagerDuty / Slack) appended to every alert policy"
  default     = []
}

variable "lunch_cutoff_schedule" {
  type        = string
  description = "Cron for LUNCH cut-off ticks (Asia/Kolkata)"
  default     = "*/15 * * * *"
}

variable "scheduler_extra_meals_enabled" {
  type        = bool
  description = "Also schedule BREAKFAST + DINNER cutoffs. Off for lunch-only MVP (saves API wakes)."
  default     = false
}

variable "expire_unpaid_schedule" {
  type        = string
  description = "Cron for expire-unpaid (Asia/Kolkata). Solo lean: every 15m."
  default     = "*/15 * * * *"
}

variable "worker_drain_schedule" {
  type        = string
  description = "Cron for push-mode /drain fallback (Asia/Kolkata). Solo lean: every 5m."
  default     = "*/5 * * * *"
}

variable "uptime_period" {
  type        = string
  description = "Uptime check period: 60s, 300s, or 600s. Longer = friendlier to scale-to-zero."
  default     = "300s"
  validation {
    condition     = contains(["60s", "300s", "600s"], var.uptime_period)
    error_message = "uptime_period must be 60s, 300s, or 600s."
  }
}

variable "uptime_regions" {
  type        = list(string)
  description = "Uptime check regions. GCP requires ≥3; keep period long (uptime_period) to limit scale-to-zero wakes."
  default     = ["ASIA_PACIFIC", "EUROPE", "USA"]
}

variable "eod_schedule" {
  type        = string
  description = "Cron for EOD settlement (Asia/Kolkata) — after dinner window"
  default     = "0 21 * * *"
}

variable "api_custom_domain" {
  type        = string
  description = "Optional custom domain for API (e.g. api.localmeals.in)"
  default     = ""
}

variable "web_custom_domain" {
  type        = string
  description = "Optional custom domain for web (e.g. app.localmeals.in)"
  default     = ""
}

variable "alert_email" {
  type        = string
  description = "Ops email for Monitoring alerts (empty = no alert policies)"
  default     = ""
}

variable "otel_enabled" {
  type        = bool
  description = "Enable OpenTelemetry traces on API + worker (needs OTLP endpoint)"
  default     = false
}

variable "otel_exporter_otlp_endpoint" {
  type        = string
  description = "OTLP HTTP traces endpoint (empty = SDK default)"
  default     = ""
}

variable "confirming_stuck_ms" {
  type        = number
  description = "Worker alerts when CONFIRMING_PAYMENT older than this many ms"
  default     = 900000
}

variable "create_tf_state_bucket" {
  type        = bool
  description = "Create GCS bucket for Terraform remote state"
  default     = false
}

variable "tf_state_bucket_name" {
  type        = string
  description = "GCS bucket name when create_tf_state_bucket=true"
  default     = "home-food-513806-tfstate"
}

variable "create_github_wif" {
  type        = bool
  description = "Create GitHub Actions WIF pool + deploy service account"
  default     = false
}

variable "github_repository" {
  type        = string
  description = "GitHub repo allowed to deploy (OWNER/REPO)"
  default     = ""
}

variable "db_connections_alert_threshold" {
  type        = number
  description = "Alert when Postgres backends exceed this (f1-micro max_connections ≈ 25)"
  default     = 20
}

variable "billing_account_id" {
  type        = string
  description = "Billing account id (XXXXXX-XXXXXX-XXXXXX) for the monthly budget; empty = no budget"
  default     = ""
}

variable "monthly_budget_inr" {
  type        = number
  description = "Monthly GCP budget in INR (alerts at 50/90/100% actual and 100% forecast)"
  default     = 5000
}

variable "log_exclusions_enabled" {
  type        = bool
  description = "Drop non-error Cloud Run platform request logs (duplicates of the app request.completed log) before ingestion"
  default     = true
}

variable "worker_push_mode" {
  type        = bool
  description = "Scale-to-zero worker woken via Pub/Sub push + 1-min Scheduler fallback (false = always-on poller)"
  default     = true
}

variable "menu_images_public" {
  type        = bool
  description = "Serve menu photos from a public-read bucket (concern photos stay private)"
  default     = true
}

variable "log_archive_enabled" {
  type        = bool
  description = "Create GCS bucket + log sink for Cloud Run logs (180-day retention). Off by default to avoid surprise storage."
  default     = false
}

variable "backup_export_bucket" {
  type        = string
  description = "Optional gs://bucket (prefer a separate project) for weekly Cloud SQL exports. Empty = stub only; no export job created yet."
  default     = ""
}
