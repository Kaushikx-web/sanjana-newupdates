import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronRight,
  Feather,
  FileUp,
  Loader2,
  Pencil,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { ShortStory } from "../types";
import {
  deleteShortStoryFromFirestore,
  saveShortStoryToFirestore,
  subscribeShortStories,
} from "../lib/firebase";
import {
  deleteAdminShortStory,
  extractShortStoryFromFile,
  fetchPublicShortStories,
  publishAdminShortStory,
} from "../lib/storeApi";

interface AdminShortStoriesPanelProps {
  adminToken: string;
  isFirebaseAdmin: boolean;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
}

const ACCEPTED_EXTENSIONS =
  ".txt,.md,.docx,.pdf,.rtf,.html,.htm,.json,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*";
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Could not read the selected text file."));
    reader.readAsText(file);
  });
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(file);
  });
}

function estimateMinutesLabel(content: string): string {
  const words = content
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return `${Math.max(1, Math.round(words / 200))} MIN READ`;
}

function estimatePageCount(content: string): number {
  const paragraphs = content
    .split("\n\n")
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length === 0) return 0;
  let pages = 1;
  let charCount = 0;
  for (const para of paragraphs) {
    if (para === "***") {
      if (charCount > 0) {
        pages += 1;
        charCount = 0;
      }
      continue;
    }
    if (charCount + para.length > 620 && charCount > 0) {
      pages += 1;
      charCount = para.length;
    } else {
      charCount += para.length;
    }
  }
  return pages;
}

export default function AdminShortStoriesPanel({
  adminToken,
  isFirebaseAdmin,
  onStatus,
  onError,
}: AdminShortStoriesPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [firestoreStories, setFirestoreStories] = useState<ShortStory[]>([]);
  const [serverStories, setServerStories] = useState<ShortStory[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [selectedFileName, setSelectedFileName] = useState("");
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractionBadge, setExtractionBadge] = useState<string>("");

  const [draft, setDraft] = useState<ShortStory | null>(null);
  const [isEditingExisting, setIsEditingExisting] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [localStatus, setLocalStatus] = useState("");
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    const unsub = subscribeShortStories((stories) => {
      setFirestoreStories(stories);
    });
    void fetchPublicShortStories().then((stories) => {
      setServerStories(stories);
    });
    return () => unsub();
  }, []);

  const customStories = useMemo<ShortStory[]>(() => {
    const byId = new Map<string, ShortStory>();
    for (const story of serverStories) {
      byId.set(story.id, story);
    }
    for (const story of firestoreStories) {
      byId.set(story.id, story);
    }
    return Array.from(byId.values()).sort(
      (a, b) =>
        new Date(b.createdAtIso || 0).getTime() - new Date(a.createdAtIso || 0).getTime()
    );
  }, [firestoreStories, serverStories]);

  const reportStatus = (msg: string) => {
    setLocalStatus(msg);
    setLocalError("");
    onStatus(msg);
  };

  const reportError = (msg: string) => {
    setLocalError(msg);
    setLocalStatus("");
    onError(msg);
  };

  const handleFileProcess = async (file: File) => {
    setLocalError("");
    setLocalStatus("");
    onError("");
    onStatus("");

    if (file.size > MAX_UPLOAD_BYTES) {
      reportError("File exceeds the 10 MB upload limit. Please choose a smaller manuscript file.");
      return;
    }

    setSelectedFileName(file.name);
    setIsExtracting(true);
    setExtractionBadge("");

    try {
      const lowerName = file.name.toLowerCase();
      const isPlainTextLike =
        lowerName.endsWith(".txt") ||
        lowerName.endsWith(".md") ||
        lowerName.endsWith(".json") ||
        lowerName.endsWith(".html") ||
        lowerName.endsWith(".htm") ||
        lowerName.endsWith(".rtf") ||
        file.type === "text/plain" ||
        file.type === "text/markdown";

      const payload: {
        fileName: string;
        mimeType: string;
        fileBase64?: string;
        rawText?: string;
      } = {
        fileName: file.name,
        mimeType: file.type || (lowerName.endsWith(".txt") ? "text/plain" : "application/octet-stream"),
      };

      if (isPlainTextLike) {
        const textContent = (await readFileAsText(file)).replace(/^\uFEFF/, "");
        if (!textContent.trim()) {
          throw new Error(`"${file.name}" appears to be empty. Please upload a file containing your short story.`);
        }
        payload.rawText = textContent;
      } else {
        payload.fileBase64 = await fileToBase64(file);
      }

      const result = await extractShortStoryFromFile(adminToken, payload);
      setIsEditingExisting(false);
      setDraft({
        ...result.story,
        sourceFileName: file.name,
      });

      const methodLabel =
        result.extractionMethod === "gemini"
          ? `Extracted & formatted (${result.wordCount} words)`
          : `Parsed & formatted (${result.wordCount} words)`;
      setExtractionBadge(methodLabel);

      if (result.warning) {
        reportStatus(`${methodLabel}. ${result.warning}`);
      } else {
        reportStatus(
          `Extracted "${result.story.title}" from ${file.name}. Review the preview below and click Publish to Short Stories.`
        );
      }
    } catch (err: any) {
      reportError(err?.message || "Could not extract a short story from the uploaded file.");
    } finally {
      setIsExtracting(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void handleFileProcess(file);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFileProcess(file);
    }
  };

  const handlePublishStory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;

    onError("");
    onStatus("");

    const cleanTitle = draft.title.trim().toUpperCase();
    const cleanSubtitle = draft.subtitle.trim() || "A Short Story by V Sanjana";
    const cleanContent = draft.content.trim();
    const cleanExcerpt = draft.excerpt.trim() || cleanContent.split("\n\n")[0]?.slice(0, 220) || cleanTitle;
    const cleanAtmosphere = draft.atmosphere.trim() || "Atmospheric & Intimate";
    const cleanLength = (draft.length.trim() || estimateMinutesLabel(cleanContent)).toUpperCase();
    const cleanEdition = (draft.edition?.trim() || "EDITION I").toUpperCase();

    if (!cleanTitle || cleanContent.length < 20) {
      onError("Please provide a title and at least 20 characters of story content.");
      return;
    }

    setIsPublishing(true);
    try {
      const generatedSlug =
        cleanTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 64) || `story-${Date.now()}`;
      const safeNewId =
        generatedSlug === "drumstick-pickle" || generatedSlug === "blue-line-metro"
          ? `${generatedSlug}-${Date.now().toString(36).slice(-4)}`
          : generatedSlug;

      const prepared: ShortStory = {
        ...draft,
        id: isEditingExisting ? draft.id : safeNewId,
        title: cleanTitle,
        subtitle: cleanSubtitle,
        content: cleanContent,
        excerpt: cleanExcerpt,
        atmosphere: cleanAtmosphere,
        length: cleanLength,
        edition: cleanEdition,
        createdAtIso: draft.createdAtIso || new Date().toISOString(),
        isBuiltIn: false,
      };

      const savedOnServer = await publishAdminShortStory(adminToken, prepared);
      setServerStories((prev) => {
        const filtered = prev.filter((s) => s.id !== savedOnServer.id);
        return [savedOnServer, ...filtered];
      });

      let cloudSaved = false;
      if (isFirebaseAdmin) {
        await saveShortStoryToFirestore(savedOnServer);
        cloudSaved = true;
      }

      setDraft(null);
      setIsEditingExisting(false);
      setSelectedFileName("");
      setExtractionBadge("");

      if (cloudSaved) {
        reportStatus(
          `"${savedOnServer.title}" is now live in the Short Stories section and saved to the cloud database.`
        );
      } else {
        reportStatus(
          `"${savedOnServer.title}" was saved locally on the server. Connect your admin Google account to sync it to the cloud database.`
        );
      }
    } catch (err: any) {
      reportError(err?.message || "Failed to publish short story.");
    } finally {
      setIsPublishing(false);
    }
  };

  const handleDeleteStory = async (story: ShortStory) => {
    setLocalError("");
    setLocalStatus("");
    onError("");
    onStatus("");
    setDeletingId(story.id);
    try {
      await deleteAdminShortStory(adminToken, story.id);
      setServerStories((prev) => prev.filter((s) => s.id !== story.id));

      if (isFirebaseAdmin) {
        await deleteShortStoryFromFirestore(story.id);
      }

      if (draft?.id === story.id) {
        setDraft(null);
      }
      setConfirmDeleteId(null);
      reportStatus(`Removed "${story.title}" from the Short Stories section.`);
    } catch (err: any) {
      reportError(err?.message || "Failed to remove short story.");
    } finally {
      setDeletingId(null);
    }
  };

  const draftWordCount = draft
    ? draft.content
        .trim()
        .split(/\s+/)
        .filter(Boolean).length
    : 0;
  const draftPageCount = draft ? estimatePageCount(draft.content) : 0;

  return (
    <div className="p-6 md:p-8 space-y-8">
      {/* Header & File Upload Zone */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
          <div>
            <span className="font-mono text-[9px] tracking-[0.22em] text-amber-200 uppercase">
              ADMIN-ONLY LITERARY PUBLISHER
            </span>
            <h2 className="mt-1 font-serif text-2xl text-alabaster">
              Add Short Story From File
            </h2>
            <p className="mt-1 font-sans text-xs text-rose-cream/75 leading-relaxed max-w-2xl">
              Upload a manuscript file (<span className="text-alabaster">.docx, .pdf, .txt, .md, .rtf, .html, .json</span>{" "}
              or a scanned story image). It will be extracted and formatted into the exact card and 3D
              book-reader structure of your Short Stories section.
            </p>
          </div>

          <span className="self-start sm:self-end rounded-sm border border-alabaster/15 bg-burgundy-950/70 px-3 py-1.5 font-mono text-[9px] tracking-[0.18em] text-rose-cream/80 uppercase">
            {customStories.length} Published + 2 Archive Stories
          </span>
        </div>

        {localStatus && (
          <div className="flex items-center space-x-2 rounded-sm border border-emerald-400/30 bg-emerald-950/50 px-4 py-2.5 text-xs text-emerald-200">
            <Check size={14} className="shrink-0" />
            <span>{localStatus}</span>
          </div>
        )}

        {localError && (
          <div className="rounded-sm border border-red-400/35 bg-red-950/60 px-4 py-2.5 text-xs text-red-200">
            {localError}
          </div>
        )}

        {/* Hidden native file input kept outside the label to prevent click event bubbling */}
        <input
          id="short-story-file-input"
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_EXTENSIONS}
          onChange={handleFileInputChange}
          className="sr-only"
          disabled={isExtracting}
        />

        {/* Drag & Drop File Upload */}
        <label
          htmlFor={isExtracting ? undefined : "short-story-file-input"}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setIsDragging(false);
          }}
          onDrop={handleDrop}
          className={`relative flex flex-col items-center justify-center rounded-sm border-2 border-dashed px-6 py-10 text-center transition-all ${
            isExtracting ? "cursor-wait opacity-80" : "cursor-pointer"
          } ${
            isDragging
              ? "border-amber-300 bg-amber-950/25"
              : "border-alabaster/20 bg-burgundy-950/55 hover:border-alabaster/40 hover:bg-burgundy-950/80"
          }`}
        >
          {isExtracting ? (
            <div className="flex flex-col items-center space-y-3">
              <Loader2 size={28} className="animate-spin text-amber-200" />
              <p className="font-serif text-lg text-alabaster">
                Extracting &amp; Formatting Manuscript...
              </p>
              <p className="font-mono text-[10px] tracking-[0.18em] text-rose-muted uppercase">
                Reading {selectedFileName || "file"} into Short Stories format
              </p>
            </div>
          ) : (
            <div className="flex flex-col items-center space-y-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-sm border border-alabaster/15 bg-burgundy-900/70 text-amber-200">
                <FileUp size={22} />
              </div>
              <div className="space-y-1">
                <p className="font-serif text-lg text-alabaster">
                  Drop your story file here, or{" "}
                  <span className="underline decoration-amber-300/60 underline-offset-4 text-amber-100">
                    browse files
                  </span>
                </p>
                <p className="font-mono text-[9px] tracking-[0.2em] text-rose-muted uppercase">
                  Supports TXT · DOCX · PDF · MD · RTF · JSON · Scanned Images (Max 10 MB)
                </p>
              </div>
              <span className="inline-flex items-center space-x-1.5 rounded-sm bg-alabaster px-4 py-2 font-mono text-[9px] font-semibold tracking-[0.2em] text-burgundy-950 uppercase mt-1">
                <Upload size={11} />
                <span>Select Manuscript File</span>
              </span>
            </div>
          )}
        </label>
      </div>

      {/* Extracted Draft Review + Exact Card Preview */}
      {draft && (
        <form
          onSubmit={handlePublishStory}
          className="rounded-sm border border-amber-300/25 bg-burgundy-950/70 p-6 space-y-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-alabaster/10 pb-4">
            <div className="flex items-center space-x-2.5">
              <Sparkles size={16} className="text-amber-200" />
              <div>
                <h3 className="font-serif text-xl text-alabaster">
                  Review Extracted Short Story
                </h3>
                <p className="font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                  {extractionBadge || "Ready to review"} · {draftWordCount} words · ~{draftPageCount}{" "}
                  reader {draftPageCount === 1 ? "page" : "pages"}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                setSelectedFileName("");
                setExtractionBadge("");
              }}
              className="inline-flex items-center space-x-1 rounded-sm border border-alabaster/20 px-3 py-1.5 font-mono text-[9px] tracking-widest text-rose-cream uppercase hover:bg-alabaster/10"
            >
              <X size={11} />
              <span>Discard Draft</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Editable Structured Fields */}
            <div className="lg:col-span-7 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="mb-1.5 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                    Story Title
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={160}
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    placeholder="e.g. MONSOON LETTERS"
                    className="w-full rounded-sm border border-alabaster/20 bg-burgundy-900/50 px-3.5 py-2 text-xs text-alabaster uppercase tracking-wide focus:border-alabaster/60 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                    Subtitle
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={240}
                    value={draft.subtitle}
                    onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })}
                    placeholder="e.g. A Memoir of Rain and Unsent Notes"
                    className="w-full rounded-sm border border-alabaster/20 bg-burgundy-900/50 px-3.5 py-2 text-xs text-alabaster focus:border-alabaster/60 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="mb-1.5 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                    Atmosphere Badge
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={draft.atmosphere}
                    onChange={(e) => setDraft({ ...draft, atmosphere: e.target.value })}
                    placeholder="e.g. Rainy & Intimate"
                    className="w-full rounded-sm border border-alabaster/20 bg-burgundy-900/50 px-3.5 py-2 text-xs text-alabaster focus:border-alabaster/60 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                    Read Length
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={40}
                    value={draft.length}
                    onChange={(e) => setDraft({ ...draft, length: e.target.value })}
                    placeholder="e.g. 5 MIN READ"
                    className="w-full rounded-sm border border-alabaster/20 bg-burgundy-900/50 px-3.5 py-2 text-xs text-alabaster uppercase focus:border-alabaster/60 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                    Edition Label
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={draft.edition || "EDITION I"}
                    onChange={(e) => setDraft({ ...draft, edition: e.target.value })}
                    placeholder="EDITION I"
                    className="w-full rounded-sm border border-alabaster/20 bg-burgundy-900/50 px-3.5 py-2 text-xs text-alabaster uppercase focus:border-alabaster/60 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                  Card &amp; Title-Page Excerpt
                </label>
                <textarea
                  rows={2}
                  required
                  maxLength={600}
                  value={draft.excerpt}
                  onChange={(e) => setDraft({ ...draft, excerpt: e.target.value })}
                  placeholder="1-2 evocative sentences shown on the story card..."
                  className="w-full resize-none rounded-sm border border-alabaster/20 bg-burgundy-900/50 px-3.5 py-2 text-xs text-alabaster leading-relaxed focus:border-alabaster/60 focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                    Formatted Story Prose
                  </label>
                  <span className="font-mono text-[9px] text-rose-muted/80">
                    Blank line = new paragraph · *** = page break
                  </span>
                </div>
                <textarea
                  rows={12}
                  required
                  value={draft.content}
                  onChange={(e) => {
                    const nextContent = e.target.value;
                    setDraft({
                      ...draft,
                      content: nextContent,
                      length: estimateMinutesLabel(nextContent),
                    });
                  }}
                  className="w-full rounded-sm border border-alabaster/20 bg-burgundy-900/50 px-4 py-3 font-serif text-sm leading-relaxed text-alabaster focus:border-alabaster/60 focus:outline-none"
                />
              </div>
            </div>

            {/* Live Card Preview Matching ShortStories.tsx Exactly */}
            <div className="lg:col-span-5 space-y-4">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[9px] tracking-[0.2em] text-amber-200 uppercase">
                  LIVE SHORT STORIES CARD PREVIEW
                </span>
                <span className="font-mono text-[8px] tracking-widest text-rose-muted uppercase">
                  Exact Public Layout
                </span>
              </div>

              <div className="group flex flex-col justify-between border border-alabaster/10 bg-burgundy-900/20 p-8 rounded-sm shadow-xl">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center space-x-2 text-rose-muted">
                      <Feather size={10} className="text-rose-cream/50" />
                      <span className="font-mono text-[9px] tracking-widest uppercase">
                        {draft.length || "5 MIN READ"}
                      </span>
                    </div>
                    <span className="font-mono text-[8px] tracking-widest text-rose-muted uppercase border border-rose-muted/20 px-2 py-0.5">
                      {draft.atmosphere || "Atmospheric"}
                    </span>
                  </div>

                  <h3 className="mt-6 font-serif text-2xl font-light text-alabaster tracking-wide uppercase">
                    {draft.title || "UNTITLED STORY"}
                  </h3>

                  <p className="mt-1 font-serif text-xs italic text-rose-cream/70">
                    {draft.subtitle || "A Short Story"}
                  </p>

                  <div className="my-5 h-[1px] bg-alabaster/10" />

                  <p className="font-sans text-xs font-light leading-relaxed text-rose-cream/70 line-clamp-3">
                    {draft.excerpt || "Your evocative story teaser will appear here."}
                  </p>
                </div>

                <div className="mt-8 flex items-center justify-between pt-4 border-t border-alabaster/5">
                  <span className="font-mono text-[9px] tracking-widest text-rose-muted uppercase">
                    {draft.edition || "EDITION I"}
                  </span>
                  <span className="flex items-center space-x-1.5 font-mono text-[10px] tracking-widest text-alabaster">
                    <span>UNFOLD STORY</span>
                    <ChevronRight size={12} className="text-rose-muted" />
                  </span>
                </div>
              </div>

              {/* Mini 3D Reader Page Sample */}
              <div className="rounded-sm border border-alabaster/15 bg-[#FAF6EE] p-5 text-burgundy-950 shadow-lg space-y-2.5">
                <div className="flex items-center justify-between border-b border-burgundy-950/10 pb-2">
                  <span className="font-mono text-[8px] tracking-[0.22em] text-burgundy-950/50 uppercase">
                    3D READER OPENING PREVIEW
                  </span>
                  <span className="font-mono text-[8px] tracking-[0.2em] text-burgundy-950/50 uppercase">
                    PAGE 1 OF {Math.max(1, draftPageCount)}
                  </span>
                </div>
                <p className="font-serif text-xs leading-relaxed text-burgundy-950/85 line-clamp-5">
                  {draft.content.split("\n\n").find((p) => p.trim() && p.trim() !== "***") ||
                    "Story prose preview..."}
                </p>
              </div>

              <button
                type="submit"
                disabled={isPublishing}
                className="w-full inline-flex items-center justify-center space-x-2 rounded-sm bg-alabaster px-5 py-3 font-mono text-[10px] font-semibold tracking-[0.2em] text-burgundy-950 uppercase hover:bg-rose-cream transition-colors disabled:opacity-50 shadow-lg"
              >
                {isPublishing ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Check size={13} />
                )}
                <span>
                  {isPublishing
                    ? "Publishing to Short Stories..."
                    : "Publish to Short Stories Section"}
                </span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Published Admin Stories Management Table */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <BookOpen size={14} className="text-rose-cream/70" />
            <h3 className="font-mono text-[10px] tracking-[0.2em] text-alabaster uppercase">
              Published Admin Stories ({customStories.length})
            </h3>
          </div>
          <span className="font-mono text-[9px] text-rose-muted">
            Built-in archive stories (Drumstick Pickle &amp; Blue Line Metro) remain preserved
          </span>
        </div>

        {customStories.length === 0 ? (
          <div className="rounded-sm border border-alabaster/10 bg-burgundy-950/40 px-6 py-8 text-center">
            <p className="font-serif text-base text-rose-cream/80">
              No custom short stories published yet.
            </p>
            <p className="mt-1 font-sans text-xs text-rose-muted">
              Upload a manuscript file above to extract, preview, and publish directly into the
              Short Stories section.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {customStories.map((story) => (
              <div
                key={story.id}
                className="flex flex-col justify-between rounded-sm border border-alabaster/12 bg-burgundy-950/55 p-5 space-y-4"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[9px] tracking-widest text-rose-muted uppercase">
                      {story.length} · {story.edition || "EDITION I"}
                    </span>
                    <span className="font-mono text-[8px] tracking-widest text-amber-200/80 uppercase border border-amber-300/20 px-2 py-0.5">
                      {story.atmosphere}
                    </span>
                  </div>
                  <h4 className="font-serif text-xl text-alabaster uppercase tracking-wide">
                    {story.title}
                  </h4>
                  <p className="font-serif text-xs italic text-rose-cream/70">{story.subtitle}</p>
                  <p className="font-sans text-xs text-rose-cream/65 line-clamp-2 pt-1">
                    {story.excerpt}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-alabaster/10 pt-3">
                  <span className="font-mono text-[9px] text-rose-muted truncate">
                    {story.sourceFileName ? `Source: ${story.sourceFileName}` : story.id}
                  </span>

                  <div className="flex items-center space-x-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setIsEditingExisting(true);
                        setDraft(story);
                        setExtractionBadge("Editing published story");
                        onStatus(`Loaded "${story.title}" into editor.`);
                      }}
                      className="inline-flex items-center space-x-1 rounded-sm border border-alabaster/20 px-2.5 py-1.5 font-mono text-[9px] tracking-wider text-alabaster uppercase hover:bg-alabaster/10"
                    >
                      <Pencil size={10} />
                      <span>Edit</span>
                    </button>

                    {confirmDeleteId === story.id ? (
                      <div className="flex items-center space-x-1.5">
                        <button
                          type="button"
                          disabled={deletingId === story.id}
                          onClick={() => void handleDeleteStory(story)}
                          className="inline-flex items-center space-x-1 rounded-sm bg-red-600/85 px-2.5 py-1.5 font-mono text-[9px] tracking-wider text-white uppercase hover:bg-red-600 disabled:opacity-50"
                        >
                          {deletingId === story.id ? (
                            <Loader2 size={10} className="animate-spin" />
                          ) : (
                            <Trash2 size={10} />
                          )}
                          <span>Confirm</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-sm border border-alabaster/20 px-2 py-1.5 font-mono text-[9px] text-rose-cream uppercase hover:bg-alabaster/10"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(story.id)}
                        className="inline-flex items-center space-x-1 rounded-sm border border-red-400/25 px-2.5 py-1.5 font-mono text-[9px] tracking-wider text-red-200 uppercase hover:bg-red-950/50"
                      >
                        <Trash2 size={10} />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
