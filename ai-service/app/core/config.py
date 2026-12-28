import os

AI_SERVICE_PORT = int(os.getenv("AI_SERVICE_PORT", "8000"))

CHROMA_HOST = os.getenv("CHROMA_HOST", "chromadb")
CHROMA_PORT = int(os.getenv("CHROMA_PORT", "8000"))
CHROMA_COLLECTION = os.getenv("CHROMA_COLLECTION", "interviewforge_docs")

# Every model call goes through OpenRouter with this one key (D-084).
OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY", "").strip()
OPENROUTER_BASE_URL = os.getenv("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1")

# Models, by their OpenRouter ids
LLM_MODEL = os.getenv("LLM_MODEL", "google/gemini-3.1-flash-lite").strip()
LLM_FALLBACK_MODEL = os.getenv("LLM_FALLBACK_MODEL", "openai/gpt-4o-mini").strip()
# Answers the coding round's questions and drafts code (D-088), with the two above behind it (D-086). Empty: the main model.
ASSISTANT_MODEL = os.getenv("ASSISTANT_MODEL", "anthropic/claude-haiku-5.5").strip()
LLM_REASONING_EFFORT = os.getenv("LLM_REASONING_EFFORT", "minimal").strip()
# Changing this means rebuilding the Chroma collection: two models' vectors can't share one.
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "openai/text-embedding-3-small").strip()
TRANSCRIPTION_MODEL = os.getenv("TRANSCRIPTION_MODEL", "openai/whisper-1").strip()

# Time limits, per attempt: a call that passes one goes to the fallback model. Main plus fallback
# must fit in the backend's 90 s for grading a coding round and 120 s for a chat reply.
LLM_TIMEOUT_SECONDS = float(os.getenv("LLM_TIMEOUT_SECONDS", "40"))
LLM_FIRST_TEXT_TIMEOUT_SECONDS = float(os.getenv("LLM_FIRST_TEXT_TIMEOUT_SECONDS", "15"))
LLM_STREAM_GAP_TIMEOUT_SECONDS = float(os.getenv("LLM_STREAM_GAP_TIMEOUT_SECONDS", "15"))
EMBEDDING_TIMEOUT_SECONDS = float(os.getenv("EMBEDDING_TIMEOUT_SECONDS", "10"))
TRANSCRIPTION_TIMEOUT_SECONDS = float(os.getenv("TRANSCRIPTION_TIMEOUT_SECONDS", "75"))

# RAG defaults
RAG_TOP_K = int(os.getenv("RAG_TOP_K", "5"))
CHUNK_SIZE_CHARS = int(os.getenv("CHUNK_SIZE_CHARS", "1200"))
CHUNK_OVERLAP_CHARS = int(os.getenv("CHUNK_OVERLAP_CHARS", "200"))
# "character" (flat recursive splitting) or "structural" (headings/paragraphs first).
CHUNK_STRATEGY = os.getenv("CHUNK_STRATEGY", "structural").strip().lower()
# Sections shorter than this are merged into their neighbour rather than stored
# as standalone fragments.
CHUNK_MIN_CHARS = int(os.getenv("CHUNK_MIN_CHARS", "350"))

# Small-to-big retrieval: embed small chunks for precision, then expand each hit
# to include its neighbouring chunks from the same document before handing the
# text to the LLM. 0 disables expansion.
# 1 measured best: sufficiency 3.38 -> 4.50 at 2.06x context. Window 2 scored
# *lower* (4.00) on 28% more text -- context dilution, not a monotonic win.
PARENT_WINDOW = int(os.getenv("PARENT_WINDOW", "1"))

# Contextual retrieval: prepend an LLM-written situating sentence to each chunk
# before embedding. Costs one cheap LLM call per chunk at index time.
CONTEXTUAL_RETRIEVAL = os.getenv("CONTEXTUAL_RETRIEVAL", "false").strip().lower() in ("1", "true", "yes")

# --- query-side retrieval (Phase 3) -----------------------------------------
# Second-stage reranking: retrieve RERANK_CANDIDATES cheaply, rerank, keep top_k.
RERANK_ENABLED = os.getenv("RERANK_ENABLED", "false").strip().lower() in ("1", "true", "yes")
RERANK_CANDIDATES = int(os.getenv("RERANK_CANDIDATES", "20"))
# Hybrid dense + BM25 fused with Reciprocal Rank Fusion.
HYBRID_ENABLED = os.getenv("HYBRID_ENABLED", "false").strip().lower() in ("1", "true", "yes")
HYBRID_CANDIDATES = int(os.getenv("HYBRID_CANDIDATES", "40"))
RRF_K = int(os.getenv("RRF_K", "60"))
# Maximal Marginal Relevance: trade a little relevance for less redundancy.
MMR_ENABLED = os.getenv("MMR_ENABLED", "false").strip().lower() in ("1", "true", "yes")
MMR_LAMBDA = float(os.getenv("MMR_LAMBDA", "0.7"))
# Per-stage routing: pick the retrieval strategy from the interview stage
# instead of applying one policy everywhere.
ROUTING_ENABLED = os.getenv("ROUTING_ENABLED", "true").strip().lower() in ("1", "true", "yes")
RERANK_TIMEOUT_SECONDS = float(os.getenv("RERANK_TIMEOUT_SECONDS", "5.0"))