"use client";

import { useRef, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { prepareMenuPhoto } from "@/lib/menuImage";
import { uploadSrc } from "@/lib/uploadUrl";

type CookIdentityCardProps = {
  slug: string;
  photoUrl: string | null;
  bio: string;
  cuisineTags: string[];
  onSaved: (next: { photoUrl: string | null; bio: string; cuisineTags: string[] }) => void;
};

const SUGGESTIONS = ["South Indian", "North Indian", "Millet", "Homestyle", "Veg", "Non-veg", "Tiffin"];

export function CookIdentityCard({
  slug,
  photoUrl,
  bio,
  cuisineTags,
  onSaved,
}: CookIdentityCardProps) {
  const { t } = useLocale();
  const fileRef = useRef<HTMLInputElement>(null);
  const [draftBio, setDraftBio] = useState(bio);
  const [draftTags, setDraftTags] = useState(cuisineTags.join(", "));
  const [previewUrl, setPreviewUrl] = useState(photoUrl);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function uploadPhoto(file: File) {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const prepared = await prepareMenuPhoto(file);
      const body = new FormData();
      body.append("file", prepared);
      const res = await authFetch(`/cooks/${slug}/identity/photo`, { method: "POST", body });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not upload photo");
      setPreviewUrl(json.url);
      onSaved({
        photoUrl: json.url,
        bio: draftBio.trim(),
        cuisineTags: draftTags
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setMsg(t("cook.identitySaved"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const tags = draftTags
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5);
      const res = await authFetch(`/cooks/${slug}/identity`, {
        method: "PATCH",
        body: JSON.stringify({
          bio: draftBio.trim() || null,
          cuisineTags: tags,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not save");
      onSaved({
        photoUrl: previewUrl,
        bio: draftBio.trim(),
        cuisineTags: tags,
      });
      setMsg(t("cook.identitySaved"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  const src = uploadSrc(previewUrl);

  return (
    <div className="card cook-settings-card">
      <div className="cook-setting-copy cook-identity-copy" style={{ marginBottom: "0.75rem" }}>
        <strong>{t("cook.identityTitle")}</strong>
        <span className="muted">{t("cook.identityHelp")}</span>
        <span className="muted">{t("cook.identityPhotoConsent")}</span>
      </div>

      <div className="cook-identity-row">
        <div className="cook-identity-photo">
          {src ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt="" />
          ) : (
            <span className="muted">{t("cook.identityNoPhoto")}</span>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void uploadPhoto(f);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="btn sm secondary"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {t("cook.identityPhoto")}
          </button>
        </div>

        <div className="cook-identity-fields">
          <label>
            <span className="muted">{t("cook.identityBio")}</span>
            <textarea
              value={draftBio}
              maxLength={400}
              rows={3}
              onChange={(e) => setDraftBio(e.target.value)}
              placeholder={t("cook.identityBioPlaceholder")}
            />
          </label>
          <label>
            <span className="muted">{t("cook.identityCuisine")}</span>
            <input
              value={draftTags}
              onChange={(e) => setDraftTags(e.target.value)}
              placeholder={t("cook.identityCuisinePlaceholder")}
            />
          </label>
          <div className="cook-identity-suggestions">
            {SUGGESTIONS.map((tag) => (
              <button
                key={tag}
                type="button"
                className="btn sm secondary"
                disabled={busy}
                onClick={() => {
                  const cur = draftTags
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean);
                  if (cur.some((c) => c.toLowerCase() === tag.toLowerCase())) return;
                  if (cur.length >= 5) return;
                  setDraftTags([...cur, tag].join(", "));
                }}
              >
                {tag}
              </button>
            ))}
          </div>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void save()}>
            {busy ? "…" : t("common.update")}
          </button>
        </div>
      </div>
      {err ? <p className="err">{err}</p> : null}
      {msg ? <p className="ok">{msg}</p> : null}
    </div>
  );
}
