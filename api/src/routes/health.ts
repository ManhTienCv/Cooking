import { Router } from 'express';
import * as healthRepo from '../repos/healthRepo.js';
import { MealPlanHandler } from '../services/mealPlanHandler.js';
import { generateContentWithMeta, type AiProviderName } from '../services/aiService.js';
import { pool } from '../db/pool.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { aiNutritionRateLimit } from '../middleware/rateLimits.js';
import { asyncHandler } from '../lib/asyncHandler.js';

export const healthRouter = Router();

function normalizePositiveNumber(value: unknown): number | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function fallbackCalories(input: {
  gender: string;
  age: number;
  heightCm: number;
  weightKg: number;
  activityLevel: string;
  goal: string;
}): number {
  const isMale = input.gender === 'male';
  const bmr = isMale
    ? 10 * input.weightKg + 6.25 * input.heightCm - 5 * input.age + 5
    : 10 * input.weightKg + 6.25 * input.heightCm - 5 * input.age - 161;

  const activityMap: Record<string, number> = {
    sedentary: 1.2,
    light: 1.375,
    moderate: 1.55,
    active: 1.725,
    very_active: 1.9,
  };
  const tdee = bmr * (activityMap[input.activityLevel] ?? 1.375);

  const goalDelta: Record<string, number> = {
    lose: -400,
    maintain: 0,
    gain: 350,
  };
  const adjusted = tdee + (goalDelta[input.goal] ?? 0);
  return Math.max(1000, Math.min(6000, Math.round(adjusted)));
}

function fallbackMacros(targetCalories: number, dietType: string): { protein_g: number; carbs_g: number; fat_g: number } {
  const ratios: Record<string, [number, number, number]> = {
    'Cân bằng': [0.25, 0.50, 0.25],
    'Giảm cân': [0.32, 0.40, 0.28],
    'Tăng cân': [0.27, 0.50, 0.23],
    'Chay': [0.22, 0.53, 0.25],
    'Keto': [0.23, 0.08, 0.69],
    'Low-carb': [0.35, 0.25, 0.40],
    'High-protein': [0.38, 0.39, 0.23],
  };
  const [pPct, cPct, fPct] = ratios[dietType] ?? ratios['Cân bằng']!;
  return {
    protein_g: Math.round((targetCalories * pPct) / 4),
    carbs_g: Math.round((targetCalories * cPct) / 4),
    fat_g: Math.round((targetCalories * fPct) / 9),
  };
}

healthRouter.get('/dashboard', requireAuth, asyncHandler(async (req, res) => {
  const stats = await healthRepo.getNutritionDashboardStats(pool, req.session.userId!);
  res.json({ success: true, stats });
}));

healthRouter.post('/ai/calorie-target', requireAuth, aiNutritionRateLimit, requireCsrf, asyncHandler(async (req, res) => {
  const age = normalizePositiveNumber(req.body?.age);
  const heightCm = normalizePositiveNumber(req.body?.height_cm);
  const weightKg = normalizePositiveNumber(req.body?.weight_kg);
  const gender = String(req.body?.gender ?? '').trim().toLowerCase();
  const activityLevel = String(req.body?.activity_level ?? '').trim().toLowerCase();
  const goal = String(req.body?.goal ?? '').trim().toLowerCase();
  const dietType = String(req.body?.diet_type ?? '').trim().slice(0, 50) || 'Cân bằng';

  if (!age || !heightCm || !weightKg || !gender || !activityLevel || !goal) {
    res.status(422).json({ success: false, message: 'Thiếu dữ liệu để tính calo.' });
    return;
  }

  const fallback = fallbackCalories({
    gender,
    age,
    heightCm,
    weightKg,
    activityLevel,
    goal,
  });
  const bmi = Number((weightKg / ((heightCm / 100) ** 2)).toFixed(1));

  const prompt = [
    'Bạn là Chuyên gia Dinh dưỡng Lâm sàng & Huấn luyện viên Thể hình. CHỈ trả về JSON thuần hợp lệ, không markdown.',
    'Phương pháp tính bắt buộc:',
    '1. Tính BMR theo công thức Mifflin-St Jeor và TDEE theo mức vận động.',
    '2. Điều chỉnh mục tiêu calo an toàn theo goal: lose (thâm hụt 350–500 kcal, không thấp hơn 1200 kcal với nữ / 1500 kcal với nam trừ trường hợp đặc biệt), maintain (~TDEE), gain (thặng dư 250–400 kcal).',
    '3. Phân bổ protein_g, carbs_g, fat_g khớp chính xác với diet_type (VD: Keto carbs <= 10%, High-protein >= 35%, Giảm cân protein >= 30%) và thỏa mãn protein_g*4 + carbs_g*4 + fat_g*9 xấp xỉ target_calories (±5%).',
    '4. Viết "notes" tiếng Việt ngắn gọn (2–3 câu): nêu ngắn BMI/TDEE ước tính, lý do chọn mức kcal/macro này và 1 mẹo áp dụng thực tế cho bữa ăn Việt Nam.',
    'JSON schema bắt buộc:',
    '{"target_calories": integer, "protein_g": integer, "carbs_g": integer, "fat_g": integer, "notes": string}',
    `Hồ sơ người dùng: tuổi=${age}, chiều cao=${heightCm}cm, cân nặng=${weightKg}kg (BMI=${bmi}), giới tính=${gender}, vận động=${activityLevel}, mục tiêu=${goal}, chế độ ăn="${dietType}".`,
    'Ràng buộc: target_calories từ 1000 đến 6000.',
  ].join('\n');

  let aiResult: Record<string, unknown> | null = null;
  let aiProvider: AiProviderName | null = null;
  try {
    const generated = await generateContentWithMeta(prompt, true);
    if (generated?.data && !Array.isArray(generated.data)) {
      aiResult = generated.data as Record<string, unknown>;
      aiProvider = generated.provider;
    }
  } catch {
    aiResult = null;
    aiProvider = null;
  }

  const aiTarget = normalizePositiveNumber(aiResult?.target_calories);
  const targetCalories = aiTarget ? Math.max(1000, Math.min(6000, Math.round(aiTarget))) : fallback;
  const macroFallback = fallbackMacros(targetCalories, dietType);
  const aiProtein = normalizePositiveNumber(aiResult?.protein_g);
  const aiCarbs = normalizePositiveNumber(aiResult?.carbs_g);
  const aiFat = normalizePositiveNumber(aiResult?.fat_g);

  res.json({
    success: true,
    data: {
      target_calories: targetCalories,
      protein_g: aiProtein ? Math.round(aiProtein) : macroFallback.protein_g,
      carbs_g: aiCarbs ? Math.round(aiCarbs) : macroFallback.carbs_g,
      fat_g: aiFat ? Math.round(aiFat) : macroFallback.fat_g,
      notes: String(
        aiResult?.notes ||
          `BMI ước tính ${bmi}. Gợi ý ${targetCalories} kcal/ngày được tính theo Mifflin-St Jeor và cân đối macro cho chế độ "${dietType}".`
      ),
      source: aiTarget && aiProvider ? aiProvider : 'fallback',
    },
  });
}));

healthRouter.get('/plans', requireAuth, asyncHandler(async (req, res) => {
  const userId = req.session.userId!;
  const plans = await healthRepo.getUserPlans(pool, userId);
  res.json({ success: true, plans });
}));

healthRouter.get('/plans/:id', requireAuth, asyncHandler(async (req, res) => {
  const userId = req.session.userId!;
  const planId = Number(req.params.id);
  if (!planId) {
    res.status(400).json({ success: false, message: 'ID không hợp lệ.' });
    return;
  }
  const plan = await healthRepo.getPlanById(pool, planId, userId);
  if (!plan) {
    res.status(404).json({ success: false, message: 'Không tìm thấy kế hoạch.' });
    return;
  }
  res.json({ success: true, plan });
}));

healthRouter.post('/plans', requireAuth, aiNutritionRateLimit, requireCsrf, asyncHandler(async (req, res) => {
  const userId = req.session.userId!;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const startDateRaw = String(body.start_date ?? '').trim();
  const endDateRaw = String(body.end_date ?? '').trim();

  const dateIsoPattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateIsoPattern.test(startDateRaw) || !dateIsoPattern.test(endDateRaw)) {
    res.status(422).json({ success: false, message: 'Ngày bắt đầu và ngày kết thúc phải có định dạng YYYY-MM-DD hợp lệ.' });
    return;
  }
  const startMs = Date.parse(`${startDateRaw}T00:00:00Z`);
  const endMs = Date.parse(`${endDateRaw}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    res.status(422).json({ success: false, message: 'Ngày kết thúc phải lớn hơn hoặc bằng ngày bắt đầu.' });
    return;
  }

  const id = await healthRepo.createPlan(pool, userId, body);
  if (!id) {
    res.status(400).json({ success: false, message: 'Không thể tạo kế hoạch.' });
    return;
  }

  // Auto-generate meals with AI if target_calories is set
  const targetCalories = Number(body.target_calories ?? 0);
  let aiMessage = '';
  if (Number.isFinite(targetCalories) && targetCalories >= 1000) {
    const dietType = String(body.diet_type ?? 'Cân bằng');
    const rawDays = Math.floor((endMs - startMs) / (24 * 60 * 60 * 1000)) + 1;
    const dayCount = Math.max(1, Math.min(14, rawDays));

    const handler = new MealPlanHandler(pool, userId, id);
    const result = await handler.autoGenerateMeals(startDateRaw, dayCount, targetCalories, dietType);
    aiMessage = result.message;
  }

  res.json({ success: true, id, aiMessage });
}));

healthRouter.delete('/plans/:id', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const userId = req.session.userId!;
  const planId = Number(req.params.id);
  const ok = await healthRepo.deletePlan(pool, planId, userId);
  if (!ok) {
    res.status(404).json({ success: false, message: 'Không tìm thấy kế hoạch.' });
    return;
  }
  res.json({ success: true });
}));

/** Compatible with PHP meal_plan_api.php (POST + action + csrf_token in body) */
healthRouter.post('/meal-plan', requireAuth, requireCsrf, asyncHandler(async (req, res) => {
  const userId = req.session.userId!;
  const body = req.body as Record<string, unknown>;
  const action = String(body.action ?? '');
  const planId = Number(body.plan_id ?? 0);

  if (!planId) {
    res.status(400).json({ success: false, message: 'Thiếu plan_id.' });
    return;
  }

  const plan = await healthRepo.getPlanById(pool, planId, userId);
  if (!plan) {
    res.status(404).json({ success: false, message: 'Kế hoạch không tồn tại.' });
    return;
  }

  const handler = new MealPlanHandler(pool, userId, planId);

  switch (action) {
    case 'add_recipe': {
      const date = String(body.date ?? '');
      const mealType = String(body.meal_type ?? '');
      const recipe = {
        id: String(body.recipe_id ?? ''),
        name: String(body.recipe_name ?? ''),
        note: String(body.recipe_note ?? ''),
        isCustom: body.is_custom === true || body.is_custom === 'true' || body.is_custom === '1',
      };
      const result = await handler.addRecipe(date, mealType, recipe);
      res.json(result);
      break;
    }
    case 'remove_recipe': {
      const date = String(body.date ?? '');
      const mealType = String(body.meal_type ?? '');
      const idMeal = Number(body.id ?? 0);
      const result = await handler.removeRecipe(date, mealType, idMeal);
      res.json(result);
      break;
    }
    case 'add_shopping_item': {
      const name = String(body.name ?? '');
      const quantity = String(body.quantity ?? '');
      const result = await handler.addShoppingItem(name, quantity);
      res.json(result);
      break;
    }
    case 'toggle_shopping_item': {
      const itemId = Number(body.item_id ?? 0);
      const result = await handler.toggleShoppingItem(itemId);
      res.json(result);
      break;
    }
    case 'remove_shopping_item': {
      const itemId = Number(body.item_id ?? 0);
      const result = await handler.removeShoppingItem(itemId);
      res.json(result);
      break;
    }
    case 'get_meal_plan': {
      const mealPlan = await handler.getMealPlan();
      res.json({
        success: true,
        mealPlan,
        nutritionTotals: healthRepo.getNutritionTotalsFromMeals(mealPlan),
      });
      break;
    }
    case 'get_shopping_list': {
      res.json({
        success: true,
        shoppingList: await handler.getShoppingList(),
      });
      break;
    }
    default:
      res.status(400).json({ success: false, message: 'Action không hợp lệ!' });
  }
}));
