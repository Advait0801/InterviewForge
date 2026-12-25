import createClient from "openapi-fetch";
import { readSse } from "./sse";
import type { components, operations, paths } from "./api/schema";
import { clearToken, getToken } from "./auth";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api";

export function emailVerificationUrl(token: string) {
  return `${API_URL}/auth/verify-email?token=${encodeURIComponent(token)}`;
}

/** End only a session explicitly rejected by the backend (D-055). */
function endSession() {
  clearToken();
  if (typeof window !== "undefined" && window.location.pathname !== "/login") {
    window.location.assign(window.location.pathname === "/peer/join" ? "/login?expired=1&next=%2Fpeer%2Fjoin" : "/login?expired=1");
  }
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly retryable?: boolean, public readonly code?: string, public readonly availableAt?: string, public readonly retryAfterSeconds?: number, public readonly customInputErrors?: { index: number; error: string }[]) {
    super(message);
    this.name = "ApiError";
  }
}

const client = createClient<paths>({
  baseUrl: API_URL,
  // Resolve fetch at request time, including when tests replace it after module load.
  fetch: (request) => globalThis.fetch(request),
});
client.use({
  async onResponse({ request, response }) {
    if (response.status === 401 && request.headers.has("Authorization")) {
      const payload: unknown = await response.clone().json().catch(() => null);
      if (typeof payload === "object" && payload !== null && "code" in payload && payload.code === "session_invalid") endSession();
    }
  },
});

function authHeaders(auth = true) {
  const token = auth ? getToken() : null;
  return token ? { Authorization: `Bearer ${token}` } : undefined;
}

/** Unwrap the generated client's envelope; domain responses remain inferred from paths. */
async function unwrap<T>(pending: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await pending;
  if (!response.ok) {
    throw responseError(error, response.status);
  }
  if (data === undefined) throw new ApiError("The server returned an empty response. Please try again.", response.status);
  return data;
}

function responseError(error: unknown, status: number): ApiError {
  let message = `Request failed (${status})`;
  let retryable: boolean | undefined;
  let code: string | undefined;
  let availableAt: string | undefined;
  let retryAfterSeconds: number | undefined;
  let customInputErrors: { index: number; error: string }[] | undefined;
  if (typeof error === "object" && error !== null) {
    if ("error" in error && typeof error.error === "string") message = error.error;
    else if ("detail" in error && typeof error.detail === "string") message = error.detail;
    if ("retryable" in error && typeof error.retryable === "boolean") retryable = error.retryable;
    if ("code" in error && typeof error.code === "string") code = error.code;
    if ("availableAt" in error && typeof error.availableAt === "string") availableAt = error.availableAt;
  }
  if (typeof error === "object" && error !== null) {
    if ("retryAfterSeconds" in error && typeof error.retryAfterSeconds === "number") retryAfterSeconds = error.retryAfterSeconds;
    if ("customInputErrors" in error && Array.isArray(error.customInputErrors)) {
      customInputErrors = error.customInputErrors.filter((item): item is { index: number; error: string } =>
        typeof item === "object" && item !== null && Number.isInteger(item.index) && typeof item.error === "string");
    }
  }
  return new ApiError(message, status, retryable, code, availableAt, retryAfterSeconds, customInputErrors);
}

export type Persona = components["schemas"]["Persona"];
export type InterviewMode = components["schemas"]["InterviewMode"];
export type InterviewStart = components["schemas"]["InterviewStart"];
export type AnswerOutcome = components["schemas"]["AnswerOutcome"];
export type Evaluation = components["schemas"]["Evaluation"];
export type InterviewHint = components["schemas"]["InterviewHint"];
export type AgentNote = components["schemas"]["AgentNote"];
export type Challenge = components["schemas"]["Challenge"];
export type StartStreamEvent = components["schemas"]["InterviewStartStreamEvent"];
export type AnswerStreamEvent = components["schemas"]["InterviewAnswerStreamEvent"];
export type StartInterviewOptions = operations["startInterviewStream"]["requestBody"]["content"]["application/json"];

export type AiRound = components["schemas"]["AiRound"];
export type AiReport = components["schemas"]["AiRoundReport"];
export type AiReplay = components["schemas"]["AiRoundReplay"];
type ChatEvent = components["schemas"]["AiRoundChatStreamEvent"];
type StreamEvent = StartStreamEvent | AnswerStreamEvent | ChatEvent;
async function consumeStream<E extends StreamEvent>(
  pending: Promise<{ response: Response; error?: unknown }>,
  onEvent: (event: E) => void,
  signal?: AbortSignal,
): Promise<Extract<E, { type: "done" }>["result"]> {
  const { response, error } = await pending;
  if (!response.ok) throw responseError(error, response.status);
  if (!response.body) throw new ApiError("The server returned an empty interview stream.", response.status);
  for await (const event of readSse<E>(response.body, signal)) {
    if (event.type === "error") throw new ApiError(event.error, event.status, event.retryable);
    onEvent(event);
    if (event.type === "done") return event.result;
  }
  throw new ApiError("The interview stream ended before confirmation. Refresh the conversation to check this turn.", 502);
}

export type Problem = components["schemas"]["ProblemSummary"];
export type ProblemDetail = components["schemas"]["ProblemDetail"];
export type Submission = components["schemas"]["SubmissionSummary"];
export type SubmissionDetail = components["schemas"]["SubmissionDetail"];
export type UserStats = components["schemas"]["UserStats"];
export type PublicProfile = components["schemas"]["PublicProfile"];
export type LeaderboardEntry = components["schemas"]["LeaderboardEntry"];
export type LeaderboardResponse = operations["getLeaderboard"]["responses"][200]["content"]["application/json"];
export type ActivityResponse = operations["getUserActivity"]["responses"][200]["content"]["application/json"];
export type AnalyticsResponse = operations["getUserAnalytics"]["responses"][200]["content"]["application/json"];
export type InterviewMessage = components["schemas"]["InterviewMessage"];
export type RubricSection = components["schemas"]["RubricSection"];
export type SystemDesignAnalysis = components["schemas"]["SystemDesignAnalysis"];
export type SystemDesignNode = SystemDesignAnalysis["nodes"][number];
export type SystemDesignEdge = SystemDesignAnalysis["edges"][number];
export type VoiceRubricSection = components["schemas"]["RubricSection"];
export type VoiceEvaluation = components["schemas"]["VoiceEvaluation"];
export type InterviewSession = components["schemas"]["InterviewSessionSummary"];
export type InterviewReport = components["schemas"]["InterviewReport"];
export type Assessment = components["schemas"]["Assessment"];
export type AssessmentProblem = components["schemas"]["AssessmentProblem"];
export type LearningPathSummary = components["schemas"]["LearningPathSummary"];
export type LearningPathDetailResponse = components["schemas"]["LearningPathDetail"];
export type PathProblemItem = LearningPathDetailResponse["problems"][number];
export type CodeReview = components["schemas"]["CodeReview"];
export type RecommendedProblemCard = components["schemas"]["ProblemCard"];
export type RevisitProblemCard = components["schemas"]["Recommendations"]["revisit"][number];
export type RecommendationsResponse = components["schemas"]["Recommendations"];

export type Language = components["schemas"]["Language"];
export type OutputDiff = components["schemas"]["OutputDiff"];
export type CustomCaseResult = components["schemas"]["CustomCaseResult"];
export type ReviewOutcome = components["schemas"]["ReviewOutcome"];
export type DailyProblem = components["schemas"]["DailyProblem"];
export type ReviewQueue = components["schemas"]["ReviewQueue"];
export type ReviewItem = components["schemas"]["ReviewItem"];
export type FocusTopic = components["schemas"]["FocusTopic"];
export type InterviewReplay = components["schemas"]["InterviewReplay"];
export type ReplayEvent = components["schemas"]["ReplayEvent"];
export type ReplayReport = components["schemas"]["ReplayReport"];
export type ShareLink = components["schemas"]["ShareLink"];
export type Integrity = components["schemas"]["Integrity"];
export type IntegrityEventType = components["schemas"]["IntegrityEventType"];
export type IntegrityEvent = operations["recordAssessmentEvents"]["requestBody"]["content"]["application/json"]["events"][number];
export type DailyHistory = Awaited<ReturnType<typeof api.getDailyHistory>>;
export type ComplexityAnalysis = components["schemas"]["ComplexityAnalysis"];
export type RatingOutcome = components["schemas"]["RatingOutcome"];
export type PeerSession = components["schemas"]["PeerSession"];
export type PeerRole = components["schemas"]["PeerRole"];
export type CreatePeerSession = operations["createPeerSession"]["requestBody"]["content"]["application/json"];
export type PeerFeedbackInput = operations["submitPeerFeedback"]["requestBody"]["content"]["application/json"];

// Preserve the public string argument signatures while validating the contract enums.
function languageValue(value: string): components["schemas"]["Language"] {
  const values: components["schemas"]["Language"][] = ["python3", "c", "cpp", "java", "javascript", "go", "rust"];
  const language = values.find((item) => item === value);
  if (!language) throw new Error("Choose a supported coding language.");
  return language;
}
function companyValue(value: string): components["schemas"]["Company"] {
  const values: components["schemas"]["Company"][] = ["amazon", "google", "meta", "apple", "microsoft", "uber", "bloomberg", "adobe", "linkedin", "airbnb"];
  const company = values.find((item) => item === value.toLowerCase());
  if (!company) throw new Error("Choose a supported interview company.");
  return company;
}
function difficultyMixValue(value: string): Assessment["difficulty_mix"] {
  const values: Assessment["difficulty_mix"][] = ["mixed", "easy", "medium", "hard"];
  const mix = values.find((item) => item === value);
  if (!mix) throw new Error("Choose a supported assessment difficulty.");
  return mix;
}

export const api = {
  listAiRounds: () => unwrap(client.GET("/ai-rounds", { headers: authHeaders() })),
  listAiProjects: () => unwrap(client.GET("/ai-rounds/projects", { headers: authHeaders() })),
  startAiRound: (project: string) => unwrap(client.POST("/ai-rounds", { headers: authHeaders(), body: { project } })),
  getAiRound: (id: string) => unwrap(client.GET("/ai-rounds/{id}", { params: { path: { id } }, headers: authHeaders() })),
  saveAiFiles: (id: string, baseRevision: number, files: { path: string; content: string }[]) => unwrap(client.PUT("/ai-rounds/{id}/files", { params: { path: { id } }, headers: authHeaders(), body: { baseRevision, files } })),
  runAiTests: (id: string) => unwrap(client.POST("/ai-rounds/{id}/runs", { params: { path: { id } }, headers: authHeaders() })),
  nextAiPart: (id: string, from: string) => unwrap(client.POST("/ai-rounds/{id}/next-part", { params: { path: { id } }, headers: authHeaders(), body: { from } })),
  finishAiRound: (id: string) => unwrap(client.POST("/ai-rounds/{id}/finish", { params: { path: { id } }, headers: authHeaders() })),
  getAiReport: (id: string) => unwrap(client.GET("/ai-rounds/{id}/report", { params: { path: { id } }, headers: authHeaders() })),
  retryAiReport: (id: string) => unwrap(client.POST("/ai-rounds/{id}/report/retry", { params: { path: { id } }, headers: authHeaders() })),
  getAiReplay: (id: string) => unwrap(client.GET("/ai-rounds/{id}/replay", { params: { path: { id } }, headers: authHeaders() })),
  chatAiRound: (id: string, message: string, onEvent: (event: ChatEvent) => void, signal: AbortSignal) =>
    consumeStream<ChatEvent>(client.POST("/ai-rounds/{id}/chat/stream", {
      params: { path: { id } }, headers: authHeaders(), body: { message }, parseAs: "stream", signal,
    }), onEvent, signal),
  getComplexity: (id: string, signal?: AbortSignal) => unwrap(client.GET("/submissions/{id}/complexity", { params: { path: { id } }, headers: authHeaders(), signal })),
  measureComplexity: (id: string, signal?: AbortSignal) => unwrap(client.POST("/submissions/{id}/complexity", { params: { path: { id } }, headers: authHeaders(), signal })),
  getRatings: () => unwrap(client.GET("/ratings/me", { headers: authHeaders() })),
  getNextProblems: (topic?: string) => unwrap(client.GET("/ratings/next", { params: { query: { topic } }, headers: authHeaders() })),
  listPeerSessions: () => unwrap(client.GET("/peer-sessions", { headers: authHeaders() })),
  createPeerSession: (body: CreatePeerSession) => unwrap(client.POST("/peer-sessions", { body, headers: authHeaders() })),
  joinPeerSession: (token: string) => unwrap(client.POST("/peer-sessions/join", { body: { token }, headers: authHeaders() })),
  getPeerSession: (id: string, signal?: AbortSignal) => unwrap(client.GET("/peer-sessions/{id}", { params: { path: { id } }, headers: authHeaders(), signal })),
  endPeerSession: (id: string) => unwrap(client.POST("/peer-sessions/{id}/end", { params: { path: { id } }, headers: authHeaders() })),
  submitPeerFeedback: (id: string, body: PeerFeedbackInput) => unwrap(client.POST("/peer-sessions/{id}/feedback", { params: { path: { id } }, body, headers: authHeaders() })),
  getPeerIceServers: (signal?: AbortSignal) => unwrap(client.GET("/peer-sessions/ice-servers", { headers: authHeaders(), signal })),
  resendVerification: () => unwrap(client.POST("/auth/resend-verification", { headers: authHeaders() })),
  recordHintViews: (id: string, count: number) => unwrap(client.POST("/problems/{id}/hints/viewed", { params: { path: { id } }, headers: authHeaders(), body: { count } })),
  getDailyProblem: (date?: string, auth = true) => unwrap(client.GET("/problems/daily", { headers: authHeaders(auth), params: { query: { date } } })),
  getDailyHistory: (days = 30, auth = true) => unwrap(client.GET("/problems/daily/history", { headers: authHeaders(auth), params: { query: { days } } })),
  getReviewQueue: () => unwrap(client.GET("/review", { headers: authHeaders() })),
  addToReview: (problemId: string) => unwrap(client.POST("/review/{problemId}", { headers: authHeaders(), params: { path: { problemId } } })),
  removeFromReview: (problemId: string) => unwrap(client.DELETE("/review/{problemId}", { headers: authHeaders(), params: { path: { problemId } } })),
  generateLearningPath: () => unwrap(client.POST("/learning-paths/generate", { headers: authHeaders() })),
  getInterviewReplay: (id: string) => unwrap(client.GET("/interviews/{id}/replay", { headers: authHeaders(), params: { path: { id } } })),
  createInterviewShare: (id: string, options: { displayName?: string | null; expiresInDays?: number | null }) => unwrap(client.POST("/interviews/{id}/share", { headers: authHeaders(), params: { path: { id } }, body: options })),
  listInterviewShares: (id: string) => unwrap(client.GET("/interviews/{id}/share", { headers: authHeaders(), params: { path: { id } } })),
  revokeInterviewShare: (id: string, linkId: string) => unwrap(client.DELETE("/interviews/{id}/share/{linkId}", { headers: authHeaders(), params: { path: { id, linkId } } })),
  getPublicInterview: (token: string) => unwrap(client.GET("/public/interviews/{token}", { headers: authHeaders(false), params: { path: { token } } })),
  recordAssessmentEvents: (id: string, events: IntegrityEvent[]) => unwrap(client.POST("/assessments/{id}/events", { headers: authHeaders(), params: { path: { id } }, body: { events } })),
  register: (username: string, email: string, password: string, fullName?: string) =>
    unwrap(client.POST("/auth/register", { body: { username, email, password, fullName } })),
  login: (identifier: string, password: string) =>
    unwrap(client.POST("/auth/login", { body: { identifier, password } })),
  forgotPassword: (email: string) =>
    unwrap(client.POST("/auth/forgot-password", { body: { email } })),
  resetPassword: (token: string, newPassword: string) =>
    unwrap(client.POST("/auth/reset-password", { body: { token, newPassword } })),
  logoutAll: () => unwrap(client.POST("/auth/logout-all", { headers: authHeaders() })),
  me: () => unwrap(client.GET("/users/me", { headers: authHeaders() })),
  changePassword: (currentPassword: string, newPassword: string) =>
    unwrap(client.POST("/users/change-password", { headers: authHeaders(), body: { currentPassword, newPassword } })),
  listProblems: (opts?: {
    difficulty?: "all" | "easy" | "medium" | "hard";
    topic?: string;
    search?: string;
    solved?: "all" | "solved" | "unsolved";
    company?: string;
    auth?: boolean;
  }) => unwrap(client.GET("/problems", {
    headers: authHeaders(opts?.auth ?? false),
    params: { query: {
      difficulty: opts?.difficulty === "all" ? undefined : opts?.difficulty,
      topic: opts?.topic === "all" ? undefined : opts?.topic,
      search: opts?.search || undefined,
      solved: opts?.solved === "all" ? undefined : opts?.solved,
      company: opts?.company === "all" ? undefined : opts?.company,
    } },
  })),
  getProblem: (id: string, auth = false) =>
    unwrap(client.GET("/problems/{id}", { params: { path: { id } }, headers: authHeaders(auth) })),
  listBookmarks: () => unwrap(client.GET("/problem-bookmarks", { headers: authHeaders() })),
  addBookmark: (problemId: string) =>
    unwrap(client.POST("/problem-bookmarks/{problemId}", { params: { path: { problemId } }, headers: authHeaders() })),
  removeBookmark: (problemId: string) =>
    unwrap(client.DELETE("/problem-bookmarks/{problemId}", { params: { path: { problemId } }, headers: authHeaders() })),
  runCode: async (problemId: string, language: string, code: string, customInputs?: string[]) => {
    const result = await unwrap(client.POST("/submissions", { headers: authHeaders(), body: { problemId, language: languageValue(language), code, mode: "run", ...(customInputs?.length ? { customInputs } : {}) } }));
    if (result.mode !== "run") throw new Error("The server did not return a Run result.");
    return result;
  },
  submitCode: async (problemId: string, language: string, code: string) => {
    const result = await unwrap(client.POST("/submissions", { headers: authHeaders(), body: { problemId, language: languageValue(language), code, mode: "submit" } }));
    if (result.mode !== "submit") throw new Error("The server did not return a Submit result.");
    return result;
  },
  startInterview: (company: string, difficulty?: string) =>
    unwrap(client.POST("/interviews", { headers: authHeaders(), body: { company: companyValue(company), difficulty } })),
  startInterviewStream: (options: StartInterviewOptions, onEvent: (event: StartStreamEvent) => void, signal?: AbortSignal) =>
    consumeStream<StartStreamEvent>(client.POST("/interviews/stream", {
      headers: authHeaders(), body: options, parseAs: "stream", signal,
    }), onEvent, signal),
  answerInterviewStream: (id: string, answer: string, onEvent: (event: AnswerStreamEvent) => void, signal?: AbortSignal) =>
    consumeStream<AnswerStreamEvent>(client.POST("/interviews/{id}/answer/stream", {
      params: { path: { id } }, headers: authHeaders(), body: { answer }, parseAs: "stream", signal,
    }), onEvent, signal),
  interviewHint: (id: string, draft?: string, signal?: AbortSignal) =>
    unwrap(client.POST("/interviews/{id}/hint", { params: { path: { id } }, headers: authHeaders(), body: { draft }, signal })),
  getInterview: (id: string, signal?: AbortSignal) =>
    unwrap(client.GET("/interviews/{id}", { params: { path: { id } }, headers: authHeaders(), signal })),
  answerInterview: (id: string, answer: string) =>
    unwrap(client.POST("/interviews/{id}/answer", { params: { path: { id } }, headers: authHeaders(), body: { answer } })),
  transcribeSpeech: (audioBase64: string, mimeType = "audio/webm", filename?: string) =>
    unwrap(client.POST("/interviews/speech/transcribe", { headers: authHeaders(), body: { audioBase64, mimeType, filename } })),
  evaluateExplanation: (audioBase64: string, question: string, mimeType = "audio/webm", filename?: string) =>
    unwrap(client.POST("/interviews/speech/evaluate-explanation", { headers: authHeaders(), body: { audioBase64, question, mimeType, filename } })),
  analyzeSystemDesign: (prompt: string, explanation: string, company?: string) =>
    unwrap(client.POST("/interviews/system-design/analyze", { headers: authHeaders(), body: { prompt, explanation, company } })),
  getSubmissions: (opts?: { problemId?: string; status?: "passed" | "failed"; language?: string; limit?: number; offset?: number }) =>
    unwrap(client.GET("/submissions", { params: { query: opts }, headers: authHeaders() })),
  getSubmission: (id: string) =>
    unwrap(client.GET("/submissions/{id}", { params: { path: { id } }, headers: authHeaders() })),
  createAssessment: (opts: { timeLimitMinutes?: number; problemCount?: number; difficultyMix?: string } = {}) =>
    unwrap(client.POST("/assessments", { headers: authHeaders(), body: { ...opts, difficultyMix: opts.difficultyMix ? difficultyMixValue(opts.difficultyMix) : undefined } })),
  getAssessment: (id: string) =>
    unwrap(client.GET("/assessments/{id}", { params: { path: { id } }, headers: authHeaders() })),
  listAssessments: () => unwrap(client.GET("/assessments", { headers: authHeaders() })),
  linkAssessmentSubmission: (assessmentId: string, problemId: string, submissionId: string) =>
    unwrap(client.POST("/assessments/{id}/solve", { params: { path: { id: assessmentId } }, headers: authHeaders(), body: { problemId, submissionId } })),
  submitAssessment: (id: string) =>
    unwrap(client.POST("/assessments/{id}/submit", { params: { path: { id } }, headers: authHeaders() })),
  listInterviews: () => unwrap(client.GET("/interviews", { headers: authHeaders() })),
  getInterviewReport: (id: string) =>
    unwrap(client.GET("/interviews/{id}/report", { params: { path: { id } }, headers: authHeaders() })),
  userStats: () => unwrap(client.GET("/users/stats", { headers: authHeaders() })),
  getPublicProfile: (username: string) => unwrap(client.GET("/users/{username}", { params: { path: { username } } })),
  getLeaderboard: (page = 1, limit = 20) => unwrap(client.GET("/leaderboard", { params: { query: { page, limit } } })),
  getUserActivity: () => unwrap(client.GET("/users/activity", { headers: authHeaders() })),
  getUserAnalytics: () => unwrap(client.GET("/users/analytics", { headers: authHeaders() })),
  uploadAvatar: (dataUri: string) => unwrap(client.POST("/users/avatar", { headers: authHeaders(), body: { avatar: dataUri } })),
  removeAvatar: () => unwrap(client.DELETE("/users/avatar", { headers: authHeaders() })),
  getLearningPaths: (auth = false) => unwrap(client.GET("/learning-paths", { headers: authHeaders(auth) })),
  getLearningPath: (slug: string, auth = false) =>
    unwrap(client.GET("/learning-paths/{slug}", { params: { path: { slug } }, headers: authHeaders(auth) })),
  completePathProblem: (slug: string, problemId: string) =>
    unwrap(client.POST("/learning-paths/{slug}/complete/{problemId}", { params: { path: { slug, problemId } }, headers: authHeaders() })),
  reviewSubmission: (submissionId: string, signal?: AbortSignal) =>
    unwrap(client.POST("/submissions/{id}/review", { params: { path: { id: submissionId } }, headers: authHeaders(), signal })),
  getRecommendations: () => unwrap(client.GET("/recommendations", { headers: authHeaders() })),
};
