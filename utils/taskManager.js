import { supabase } from './supabase';
import { trackEvent } from './eventTracker';

const IMPORTANCE_WEIGHTS = {
  kinda: 1,
  a_lot: 2,
  critical: 3,
};

const MOMENTUM_EVENTS = {
  task_completed: 6,
  task_skipped: -2,
  breakdown_requested: 1,
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function parseDifficulty(difficulty) {
  const parsed = Number.parseInt(String(difficulty ?? 3), 10);
  return clamp(Number.isNaN(parsed) ? 3 : parsed, 1, 5);
}

function scoreTask(task, userProfile, session) {
  const importance = IMPORTANCE_WEIGHTS[task.importance] ?? IMPORTANCE_WEIGHTS.kinda;
  const difficulty = parseDifficulty(task.difficulty);
  const easiness = 6 - difficulty;
  let score = importance * 0.6 + easiness * 0.4;

  if ((task.skip_count ?? 0) >= 2) {
    score *= 0.7;
  }

  const targetDifficulty = Number(session?.difficultyLevel ?? userProfile?.preferred_step_count);
  if (!Number.isNaN(targetDifficulty) && targetDifficulty === difficulty) {
    score += 0.5;
  }

  return score;
}

export function selectNextTask(tasks, userProfile = null, session = null) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return null;
  }

  return [...tasks].sort((a, b) => {
    const scoreDelta = scoreTask(b, userProfile, session) - scoreTask(a, userProfile, session);
    if (scoreDelta !== 0) {
      return scoreDelta;
    }
    return new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime();
  })[0];
}

export async function getSessionState(userId) {
  if (!userId) {
    return {
      momentum: 50,
      consecutiveSkips: 0,
      difficultyLevel: 3,
      tasksToday: 0,
      profile: null,
    };
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const [{ data: profile }, { data: events }, { count: tasksToday }] = await Promise.all([
    supabase.from('behavioral_profiles').select('*').eq('user_id', userId).maybeSingle(),
    supabase
      .from('behavioral_events')
      .select('event_type, created_at, momentum_at_event, difficulty_level')
      .eq('user_id', userId)
      .gte('created_at', today.toISOString())
      .order('created_at', { ascending: false })
      .limit(25),
    supabase
      .from('tasks')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('status', 'completed')
      .gte('completed_at', today.toISOString()),
  ]);

  const recentEvents = events ?? [];
  let consecutiveSkips = 0;
  for (const event of recentEvents) {
    if (event.event_type !== 'task_skipped') {
      break;
    }
    consecutiveSkips += 1;
  }

  const momentum = clamp(
    Math.round(recentEvents[0]?.momentum_at_event ?? profile?.momentum_avg ?? 50),
    0,
    100,
  );
  const difficultyLevel = clamp(
    3 + (momentum >= 70 ? 1 : 0) - (momentum <= 35 || consecutiveSkips >= 2 ? 1 : 0),
    1,
    5,
  );

  return {
    momentum,
    consecutiveSkips,
    difficultyLevel,
    tasksToday: tasksToday ?? 0,
    profile: profile ?? null,
  };
}

export async function getActiveQueue(userId) {
  if (!userId) {
    return [];
  }

  const { data, error } = await supabase
    .from('tasks')
    .select('*')
    .eq('user_id', userId)
    .eq('status', 'active');

  if (error) {
    throw error;
  }

  const session = await getSessionState(userId);
  return [...(data ?? [])].sort(
    (a, b) => scoreTask(b, session.profile, session) - scoreTask(a, session.profile, session),
  );
}

export async function updateMomentum(userId, event) {
  const eventType = typeof event === 'string' ? event : event?.type ?? event?.event_type;
  const delta = MOMENTUM_EVENTS[eventType] ?? 0;
  const session = await getSessionState(userId);
  const momentum = clamp(session.momentum + delta, 0, 100);

  await supabase
    .from('behavioral_profiles')
    .update({ momentum_avg: momentum, last_updated: new Date().toISOString() })
    .eq('user_id', userId);

  return momentum;
}

export async function completeTask(taskId, userId) {
  const { data: task, error: fetchError } = await supabase
    .from('tasks')
    .select('*')
    .eq('id', taskId)
    .eq('user_id', userId)
    .maybeSingle();

  if (fetchError) {
    throw fetchError;
  }

  const momentum = await updateMomentum(userId, 'task_completed');

  const { error } = await supabase
    .from('tasks')
    .update({ status: 'completed', completed_at: new Date().toISOString() })
    .eq('id', taskId)
    .eq('user_id', userId);

  if (error) {
    throw error;
  }

  await trackEvent(
    'task_completed',
    {
      task_id: taskId,
      task_category: task?.category ?? null,
      difficulty_level: task?.difficulty ?? null,
      momentum_at_event: momentum,
    },
    userId,
  );

  return { ok: true, momentum };
}

export async function skipTask(taskId, userId) {
  const { data: task, error: fetchError } = await supabase
    .from('tasks')
    .select('*')
    .eq('id', taskId)
    .eq('user_id', userId)
    .maybeSingle();

  if (fetchError) {
    throw fetchError;
  }

  const nextSkipCount = (task?.skip_count ?? 0) + 1;
  const momentum = await updateMomentum(userId, 'task_skipped');

  const { error } = await supabase
    .from('tasks')
    .update({ skip_count: nextSkipCount })
    .eq('id', taskId)
    .eq('user_id', userId);

  if (error) {
    throw error;
  }

  await trackEvent(
    'task_skipped',
    {
      task_id: taskId,
      task_category: task?.category ?? null,
      difficulty_level: task?.difficulty ?? null,
      momentum_at_event: momentum,
      consecutive_skips_at_event: nextSkipCount,
    },
    userId,
  );

  return { ok: true, momentum };
}
