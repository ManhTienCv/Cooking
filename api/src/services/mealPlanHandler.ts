import type { Pool } from 'pg';
import * as healthRepo from '../repos/healthRepo.js';
import type { PlanMealRecipeInput } from '../repos/healthRepo.js';
import { generateContent, generateContentWithMeta } from './aiService.js';

export class MealPlanHandler {
  constructor(
    private readonly pool: Pool,
    _userId: number,
    private readonly planId: number
  ) {}

  // Lấy danh sách thực đơn (bữa sáng, trưa, tối) của kế hoạch ăn uống hiện tại từ cơ sở dữ liệu
  async getMealPlan(): Promise<Record<string, { breakfast: unknown[]; lunch: unknown[]; dinner: unknown[] }>> {
    return healthRepo.getPlanMeals(this.pool, this.planId);
  }

  // Thêm một món ăn vào thực đơn của một ngày và bữa ăn cụ thể, ước tính dinh dưỡng bằng AI và trả về danh sách thực đơn cùng tổng dinh dưỡng mới
  async addRecipe(date: string, mealType: string, recipe: PlanMealRecipeInput): Promise<{
    success: boolean;
    message: string;
    mealPlan?: unknown[];
    nutritionTotals?: { calories: number; protein: number; carbs: number; fat: number };
  }> {
    let nutrition;
    try {
      nutrition = await this.estimateNutrition(recipe.name);
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'Tên món ăn không hợp lệ hoặc không có thật.' };
    }

    const withNutrition = { ...recipe, nutrition };
    const ok = await healthRepo.addMeal(this.pool, this.planId, date, mealType, withNutrition);
    if (!ok) return { success: false, message: 'Không thể lưu món ăn vào cơ sở dữ liệu.' };

    const mealPlan = await this.getMealPlan();
    const day = mealPlan[date]?.[mealType as 'breakfast' | 'lunch' | 'dinner'] ?? [];
    return {
      success: true,
      message: `Đã thêm ${recipe.name} vào thực đơn.`,
      mealPlan: day,
      nutritionTotals: healthRepo.getNutritionTotalsFromMeals(mealPlan),
    };
  }

  // Xóa một món ăn khỏi thực đơn dựa trên ID món ăn, sau đó cập nhật lại thực đơn và tính lại tổng dinh dưỡng
  async removeRecipe(
    date: string,
    mealType: string,
    mealId: number
  ): Promise<{
    success: boolean;
    message: string;
    mealPlan?: unknown[];
    nutritionTotals?: { calories: number; protein: number; carbs: number; fat: number };
  }> {
    const ok = await healthRepo.removeMeal(this.pool, mealId, this.planId);
    if (!ok) return { success: false, message: 'Không tìm thấy món ăn hoặc xóa thất bại.' };

    const mealPlan = await this.getMealPlan();
    const day = mealPlan[date]?.[mealType as 'breakfast' | 'lunch' | 'dinner'] ?? [];
    return {
      success: true,
      message: 'Đã xóa món ăn.',
      mealPlan: day,
      nutritionTotals: healthRepo.getNutritionTotalsFromMeals(mealPlan),
    };
  }

  // Lấy danh sách nguyên liệu cần mua (Shopping List) thuộc kế hoạch ăn uống này
  getShoppingList(): Promise<{ id: number; name: string; quantity: string; checked: boolean }[]> {
    return healthRepo.getShoppingList(this.pool, this.planId);
  }

  // Thêm một mặt hàng/nguyên liệu mới vào danh sách mua sắm
  async addShoppingItem(name: string, quantity = ''): Promise<{
    success: boolean;
    message: string;
    shoppingList?: { id: number; name: string; quantity: string; checked: boolean }[];
  }> {
    const n = name.trim();
    if (!n) return { success: false, message: 'Tên là bắt buộc.' };
    const ok = await healthRepo.addShoppingItem(this.pool, this.planId, n, quantity.trim());
    if (!ok) return { success: false, message: 'Không thể lưu mục mua sắm.' };
    return { success: true, message: `Đã thêm ${n}.`, shoppingList: await this.getShoppingList() };
  }

  // Đánh dấu (tick/untick) một mặt hàng trong danh sách mua sắm là đã mua hoặc chưa mua
  async toggleShoppingItem(itemId: number): Promise<{
    success: boolean;
    message?: string;
    shoppingList?: { id: number; name: string; quantity: string; checked: boolean }[];
  }> {
    const ok = await healthRepo.toggleShoppingItem(this.pool, itemId, this.planId);
    if (!ok) return { success: false, message: 'Cập nhật thất bại.' };
    return { success: true, shoppingList: await this.getShoppingList() };
  }

  // Xóa hoàn toàn một mặt hàng khỏi danh sách mua sắm
  async removeShoppingItem(itemId: number): Promise<{
    success: boolean;
    message: string;
    shoppingList?: { id: number; name: string; quantity: string; checked: boolean }[];
  }> {
    const ok = await healthRepo.removeShoppingItem(this.pool, itemId, this.planId);
    if (!ok) return { success: false, message: 'Xóa thất bại.' };
    return { success: true, message: 'Đã xóa.', shoppingList: await this.getShoppingList() };
  }

  /**
   * Tự động sinh thực đơn nhiều ngày bằng AI (ưu tiên Gemini 3 Flash) theo chuẩn dinh dưỡng lâm sàng.
   */
  async autoGenerateMeals(
    startDate: string,
    days: number,
    targetCalories: number,
    dietType: string
  ): Promise<{ success: boolean; message: string }> {
    const cleanDiet = (dietType ?? '').trim().slice(0, 50) || 'Cân bằng';
    const dietProfile = getDietProfile(cleanDiet);
    const breakfastKcal = Math.round(targetCalories * 0.27);
    const lunchKcal = Math.round(targetCalories * 0.40);
    const dinnerKcal = Math.max(200, targetCalories - breakfastKcal - lunchKcal);

    const prompt = [
      'Bạn là Chuyên gia Dinh dưỡng Lâm sàng và Đầu bếp gia đình Việt Nam với 15 năm kinh nghiệm thiết kế thực đơn cá nhân hóa.',
      `Nhiệm vụ: Thiết kế thực đơn chi tiết, khoa học, ngon miệng và dễ nấu cho đúng ${days} ngày liên tiếp.`,
      '',
      'THÔNG SỐ MỤC TIÊU BẮT BUỘC:',
      `- Tổng năng lượng mỗi ngày: ${targetCalories} kcal (sai số chặt trong khoảng ±6%).`,
      `- Phân bổ năng lượng theo nhịp sinh học: Sáng (breakfast) ~${breakfastKcal} kcal (25–30%), Trưa (lunch) ~${lunchKcal} kcal (38–42%), Tối (dinner) ~${dinnerKcal} kcal (30–35%).`,
      `- Chế độ ăn: "${cleanDiet}" — ${dietProfile.instructions}`,
      `- Tỷ lệ Macro mục tiêu theo chế độ ăn: ${dietProfile.macroRatio}`,
      `- Thực phẩm ưu tiên: ${dietProfile.preferred}`,
      `- Thực phẩm TUYỆT ĐỐI TRÁNH: ${dietProfile.avoid}`,
      '',
      'TIÊU CHUẨN CHẤT LƯỢNG THỰC ĐƠN:',
      '1. Dùng tên món ăn Việt Nam thực tế, gần gũi, dễ mua nguyên liệu ở chợ/siêu thị Việt Nam và ghi rõ định lượng khẩu phần thực tế ngay trong tên món (VD: "Phở gà ta ít bánh phở + rau thơm (1 tô vừa)", "Cơm gạo lứt 1 chén + Cá thu sốt cà chua 140g + Bông cải xanh luộc").',
      '2. Đa dạng tuyệt đối: KHÔNG lặp lại tên món trong suốt toàn bộ các ngày; luân phiên hài hòa các nguồn đạm phù hợp chế độ ăn và kỹ thuật chế biến (hấp, luộc, áp chảo ít dầu, nướng nồi chiên không dầu, kho nhạt, canh/súp).',
      '3. Chính xác sinh hóa dinh dưỡng: Mọi món phải thỏa mãn công thức (protein * 4 + carbs * 4 + fat * 9) xấp xỉ calories (lệch tối đa 10%); tất cả giá trị là số nguyên không âm.',
      '4. Mỗi bữa gồm 1 món/combo hoàn chỉnh kèm ghi chú "note" ngắn gọn (<= 90 ký tự) gợi ý mẹo nấu nhanh, cách giảm dầu/muối hoặc lưu ý dinh dưỡng.',
      `5. Trả về đúng ${days} phần tử với "day" đánh số liên tiếp từ 0 đến ${days - 1}.`,
      '',
      'ĐỊNH DẠNG ĐẦU RA (CHỈ trả về JSON Array hợp lệ, KHÔNG markdown, KHÔNG giải thích ngoài JSON):',
      '[{"day":0,"meals":{"breakfast":[{"name":"Yến mạch nấu sữa hạt + 1 quả trứng luộc + chuối (1 tô)","calories":430,"protein":22,"carbs":52,"fat":14,"note":"Nấu yến mạch 5 phút, không thêm đường tinh luyện"}],"lunch":[{"name":"Cơm gạo lứt 1 chén + Ức gà áp chảo 150g + Canh bí đao","calories":640,"protein":48,"carbs":68,"fat":18,"note":"Áp chảo lửa vừa 6 phút để thịt mềm ẩm"}],"dinner":[{"name":"Cá lóc hấp bầu 150g + Rau muống luộc chấm nước tương gừng","calories":480,"protein":38,"carbs":38,"fat":18,"note":"Hấp cách thủy giữ trọn vị ngọt, ăn trước 19h30"}]}}]',
    ].join('\n');

    try {
      const generated = await generateContentWithMeta(prompt, true, 42_000);
      const rawData = generated?.data;
      const dayItems = Array.isArray(rawData)
        ? rawData
        : rawData && typeof rawData === 'object'
          ? (['days', 'plan', 'mealPlan', 'meals']
              .map((k) => (rawData as Record<string, unknown>)[k])
              .find((v) => Array.isArray(v)) as unknown[] | undefined) ?? []
          : [];
      if (generated && dayItems.length > 0) {
        const saved = await this.saveMealsFromAiResult(dayItems, startDate, days);
        if (saved > 0) {
          const providerLabel =
            generated.provider === 'gemini'
              ? 'Gemini AI'
              : generated.provider === 'groq'
                ? 'Groq AI'
                : 'AI';
          return {
            success: true,
            message: `${providerLabel} đã thiết kế ${saved} bữa ăn chuẩn dinh dưỡng cho ${days} ngày.`,
          };
        }
      }
    } catch (err) {
      console.error('[AutoGenerate] AI failed, using fallback:', err instanceof Error ? err.message : err);
    }

    // Fallback: dùng thực đơn mẫu phù hợp chế độ ăn khi AI không khả dụng
    console.log('[AutoGenerate] Using diet-aware fallback meal templates');
    const saved = await this.saveFallbackMeals(startDate, days, targetCalories, cleanDiet);
    return {
      success: true,
      message: `Đã tạo ${saved} bữa ăn mẫu phù hợp chế độ "${cleanDiet}" cho ${days} ngày (AI tạm thời không khả dụng).`,
    };
  }

  // Lưu danh sách món ăn được trả về từ kết quả AI vào cơ sở dữ liệu tương ứng với từng ngày
  private async saveMealsFromAiResult(result: unknown[], startDate: string, days: number): Promise<number> {
    const parts = startDate.split('-');
    const baseDate = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    const allowedMealTypes = new Set(['breakfast', 'lunch', 'dinner']);
    let addedCount = 0;

    let idx = 0;
    for (const dayData of result as {
      meals?: Record<
        string,
        { name?: string; note?: string; calories?: number; protein?: number; carbs?: number; fat?: number }[]
      >;
    }[]) {
      const offset = idx++;
      if (offset >= days) break;
      const current = new Date(baseDate);
      current.setDate(current.getDate() + offset);
      const dateStr = `${current.getFullYear()}-${String(current.getMonth() + 1).padStart(2, '0')}-${String(current.getDate()).padStart(2, '0')}`;

      for (const [rawMealType, dishes] of Object.entries(dayData?.meals ?? {})) {
        const mealType = rawMealType.toLowerCase().trim();
        if (!allowedMealTypes.has(mealType) || !Array.isArray(dishes)) continue;
        for (const dish of dishes) {
          const name = String(dish?.name ?? '').trim();
          if (!name) continue;

          const protein = Math.max(0, Math.round(Number(dish?.protein ?? 15) || 0));
          const carbs = Math.max(0, Math.round(Number(dish?.carbs ?? 40) || 0));
          const fat = Math.max(0, Math.round(Number(dish?.fat ?? 10) || 0));
          const rawCal = Math.round(Number(dish?.calories ?? 0) || 0);
          const macroCal = protein * 4 + carbs * 4 + fat * 9;
          const calories = rawCal >= 50 ? rawCal : Math.max(100, macroCal || 400);

          const recipe: PlanMealRecipeInput = {
            id: '',
            name: name.slice(0, 200),
            note: String(dish?.note ?? '').trim().slice(0, 240),
            isCustom: false,
            nutrition: { calories, protein, carbs, fat },
          };
          await healthRepo.addMeal(this.pool, this.planId, dateStr, mealType, recipe);
          addedCount++;
        }
      }
    }
    return addedCount;
  }

  // Lưu thực đơn mẫu (dự phòng khi AI không khả dụng) phù hợp chế độ ăn, tự căn chỉnh calo theo mục tiêu
  private async saveFallbackMeals(startDate: string, days: number, targetCalories: number, dietType: string): Promise<number> {
    const pools = getFallbackPoolsByDiet(dietType);

    const ratio = Math.max(0.55, Math.min(2.2, targetCalories / pools.baselineDailyKcal));
    const parts = startDate.split('-');
    const baseDate = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    let addedCount = 0;

    for (let i = 0; i < days; i++) {
      const current = new Date(baseDate);
      current.setDate(current.getDate() + i);
      const dateStr = `${current.getFullYear()}-${String(current.getMonth() + 1).padStart(2, '0')}-${String(current.getDate()).padStart(2, '0')}`;

      const bf = pools.breakfast[i % pools.breakfast.length]!;
      const lc = pools.lunch[i % pools.lunch.length]!;
      const dn = pools.dinner[i % pools.dinner.length]!;

      for (const [mealType, dish] of [['breakfast', bf], ['lunch', lc], ['dinner', dn]] as const) {
        const recipe: PlanMealRecipeInput = {
          id: '',
          name: dish.name,
          note: dish.note ?? '',
          isCustom: false,
          nutrition: {
            calories: Math.round(dish.cal * ratio),
            protein: Math.round(dish.p * ratio),
            carbs: Math.round(dish.c * ratio),
            fat: Math.round(dish.f * ratio),
          },
        };
        await healthRepo.addMeal(this.pool, this.planId, dateStr, mealType, recipe);
        addedCount++;
      }
    }
    return addedCount;
  }

  // Ước lượng dinh dưỡng (calo, đạm, tinh bột, chất béo) của món ăn bằng AI (ưu tiên Gemini).
  // Nếu AI từ chối (món ăn không có thật hoặc vô nghĩa), hàm sẽ báo lỗi.
  // Nếu AI lỗi hệ thống, hàm sẽ tự động dùng thuật toán ước tính dự phòng (fallback).
  private async estimateNutrition(recipeName: string): Promise<{ calories: number; protein: number; carbs: number; fat: number }> {
    const safeName = recipeName.trim().slice(0, 150);
    if (safeName.length < 2) {
      throw new Error('Tên món ăn quá ngắn hoặc không hợp lệ. Vui lòng nhập tên món ăn thực tế.');
    }

    const prompt = [
      'Bạn là chuyên gia thẩm định dinh dưỡng thực phẩm (chuyên ẩm thực Việt Nam & quốc tế).',
      `Hãy kiểm tra chuỗi "${safeName}" có phải là món ăn, thực phẩm hoặc đồ uống ăn/uống được có thật hay không.`,
      'Quy tắc bắt buộc:',
      '1. Nếu là chuỗi vô nghĩa ("a", "abc", "asdf"), đồ vật/khái niệm không ăn được ("xe máy", "hello") hoặc ngôn từ phản cảm, CHỈ trả về: {"valid": false}.',
      '2. Nếu là món ăn/đồ uống có thật, ước lượng chuẩn 1 khẩu phần người trưởng thành Việt Nam (thỏa mãn calories ≈ protein*4 + carbs*4 + fat*9) và CHỈ trả về JSON:',
      '{"valid": true, "calories": integer, "protein": integer, "carbs": integer, "fat": integer}',
      'Không markdown, không giải thích.',
    ].join('\n');

    const apiResult = await generateContent(prompt);
    if (apiResult && typeof apiResult === 'object' && !Array.isArray(apiResult)) {
      const o = apiResult as Record<string, unknown>;
      if (o.valid === false || o.valid === 'false') {
        throw new Error('Tên món ăn không hợp lệ hoặc không có thật.');
      }
      if (o.valid === true || o.valid === 'true' || ('calories' in o && 'protein' in o)) {
        return {
          calories: Math.max(0, Math.round(Number(o.calories || 0))),
          protein: Math.max(0, Math.round(Number(o.protein || 0))),
          carbs: Math.max(0, Math.round(Number(o.carbs || 0))),
          fat: Math.max(0, Math.round(Number(o.fat || 0))),
        };
      }
    }

    if (safeName.length < 3) {
      throw new Error('Tên món ăn quá ngắn hoặc không hợp lệ. Vui lòng nhập tên món ăn thực tế.');
    }
    return estimateNutritionFallback(safeName);
  }
}

function estimateNutritionFallback(recipeName: string): { calories: number; protein: number; carbs: number; fat: number } {
  const name = recipeName.toLowerCase();
  
  const knownWords = ['cơm', 'phở', 'bún', 'bánh', 'thịt', 'cá', 'gà', 'bò', 'tôm', 'cua', 'mực', 'trứng', 'đậu', 'rau', 'canh', 'lẩu', 'cháo', 'xôi', 'mì', 'chè', 'kem', 'sữa', 'trà', 'nước', 'salad', 'chicken', 'beef', 'pork', 'fish', 'rice', 'noodle', 'soup', 'bread', 'pizza', 'burger', 'khoai', 'bơ', 'chuối', 'táo', 'cam'];
  const hasKnownWord = knownWords.some(w => name.includes(w));
  
  if (!hasKnownWord) {
    throw new Error('Tên món ăn không có thật hoặc hệ thống không thể nhận diện. Vui lòng nhập một món ăn cụ thể.');
  }

  const nutrition = { calories: 400, protein: 15, carbs: 40, fat: 10 };

  const rules: { keywords: string[]; impact: Partial<typeof nutrition> }[] = [
    { keywords: ['chicken', 'beef', 'pork', 'fish', 'shrimp', 'egg'], impact: { protein: 15, calories: 50 } },
    { keywords: ['rice', 'noodle', 'bread', 'potato'], impact: { carbs: 30, calories: 100 } },
    { keywords: ['fried', 'butter', 'cheese'], impact: { fat: 15, calories: 150 } },
    { keywords: ['salad', 'steamed', 'boiled', 'vegan'], impact: { calories: -100, fat: -5, carbs: -10 } },
    { keywords: ['soup'], impact: { calories: -50 } },
  ];

  for (const rule of rules) {
    for (const kw of rule.keywords) {
      if (name.includes(kw)) {
        for (const [k, val] of Object.entries(rule.impact)) {
          const key = k as keyof typeof nutrition;
          if (key in nutrition && typeof val === 'number') nutrition[key] += val;
        }
      }
    }
  }

  for (const k of Object.keys(nutrition) as (keyof typeof nutrition)[]) nutrition[k] = Math.max(0, nutrition[k]);
  for (const k of Object.keys(nutrition) as (keyof typeof nutrition)[]) {
    const v = nutrition[k];
    const variance = Math.floor(v * 0.1);
    nutrition[k] += Math.floor(Math.random() * (2 * variance + 1)) - variance;
    nutrition[k] = Math.max(0, nutrition[k]);
  }
  return nutrition;
}

interface DietProfile {
  instructions: string;
  macroRatio: string;
  preferred: string;
  avoid: string;
}

/**
 * Hồ sơ hướng dẫn dinh dưỡng chuyên sâu cho từng chế độ ăn để Gemini sinh thực đơn chính xác.
 */
function getDietProfile(dietType: string): DietProfile {
  const map: Record<string, DietProfile> = {
    'Cân bằng': {
      instructions: 'Chế độ ăn cân bằng đầy đủ 4 nhóm chất theo nguyên tắc đĩa ăn 50% rau củ - 25% đạm chất lượng - 25% tinh bột hấp thu chậm.',
      macroRatio: 'Protein 22–26%, Carbs 48–52%, Fat 24–28%',
      preferred: 'Cơm gạo lứt/trắng vừa phải, cá, ức gà, thịt nạc, tôm, trứng, đậu phụ, đa dạng rau xanh & canh thanh',
      avoid: 'Đồ chiên ngập dầu, nước ngọt có đường, thực phẩm siêu chế biến',
    },
    'Giảm cân': {
      instructions: 'Tạo cảm giác no lâu bằng đạm nạc + chất xơ cao, kiểm soát chặt dầu mỡ và tinh bột tinh chế để bảo toàn khối cơ khi giảm mỡ.',
      macroRatio: 'Protein 30–35%, Carbs 35–42%, Fat 23–28%',
      preferred: 'Ức gà hấp/áp chảo, cá hấp, tôm luộc, trứng, khoai lang, yến mạch, cơm gạo lứt ít, gỏi/salad, canh rau củ',
      avoid: 'Chiên ngập dầu, thịt mỡ ba chỉ, da gà, nước sốt béo đặc, bánh ngọt, xôi nhiều mỡ',
    },
    'Tăng cân': {
      instructions: 'Tăng mật độ năng lượng lành mạnh kết hợp đạm cao và tinh bột phức hợp để tăng cân khỏe mạnh (tăng cơ, hạn chế tích mỡ xấu).',
      macroRatio: 'Protein 25–30%, Carbs 48–52%, Fat 22–27%',
      preferred: 'Cơm đầy đủ, thịt bò, cá hồi, thịt kho trứng, xôi đậu/gà, bánh mì trứng bơ, sữa hạt, đậu phộng, quả bơ',
      avoid: 'Đồ ăn nhanh nhiều dầu chuyển hóa (trans fat), nước có gas thay bữa chính',
    },
    'Chay': {
      instructions: 'Thuần thực vật / Chay lành mạnh chuẩn ẩm thực chay Việt Nam, đảm bảo đủ đạm thực vật hoàn chỉnh từ các loại đậu, nấm và hạt.',
      macroRatio: 'Protein 20–25%, Carbs 50–55%, Fat 22–28%',
      preferred: 'Đậu hũ non/chiên không dầu, tempeh, nấm đông cô/đùi gà, đậu lăng, đậu gà, hạt chia/óc chó, rau củ, nước tương & gia vị chay',
      avoid: 'TUYỆT ĐỐI KHÔNG thịt, cá, hải sản, nước dùng xương, nước mắm mặn, mắm tôm',
    },
    'Keto': {
      instructions: 'Chế độ Ketogenic cực ít tinh bột (< 25–35g net carbs/ngày), giàu chất béo tốt và đạm vừa phải để kích hoạt trạng thái đốt mỡ.',
      macroRatio: 'Protein 20–25%, Carbs 5–10%, Fat 65–72%',
      preferred: 'Cá hồi, cá thu, thịt ba chỉ/bò áp chảo dầu ô liu, trứng gà, quả bơ, phô mai, cốt dừa không đường, rau lá xanh ít tinh bột (bông cải, cải bó xôi, bí ngòi)',
      avoid: 'TUYỆT ĐỐI KHÔNG cơm, phở, bún, miến, bánh mì, khoai, ngô, đường, trái cây nhiều ngọt',
    },
    'Low-carb': {
      instructions: 'Giảm mạnh tinh bột tinh chế, tập trung vào đạm chất lượng cao, rau xanh giàu chất xơ và chất béo tốt giúp ổn định đường huyết.',
      macroRatio: 'Protein 32–38%, Carbs 20–28%, Fat 35–42%',
      preferred: 'Thịt nạc nướng/áp chảo, cá kho nhạt, hải sản, trứng, đậu phụ, súp lơ, salad rau trộn dầu ô liu, bí đỏ/khoai lang khẩu phần nhỏ',
      avoid: 'Cơm trắng nhiều, bún/phở nhiều bánh, bánh mì trắng, đồ ngọt có đường',
    },
    'High-protein': {
      instructions: 'Tối ưu tổng hợp cơ bắp và phục hồi vận động với tối thiểu 30–40g đạm mỗi bữa chính từ nguồn thực phẩm ít béo bão hòa.',
      macroRatio: 'Protein 35–42%, Carbs 35–42%, Fat 20–25%',
      preferred: 'Ức gà, thăn bò, cá ngừ/cá hồi, tôm sú, lòng trắng + trứng nguyên quả, sữa chua Hy Lạp, đậu hũ, cơm gạo lứt/khoai lang',
      avoid: 'Bữa ăn chỉ toàn tinh bột thiếu đạm, đồ chiên nhiều mỡ ít đạm',
    },
  };
  return map[dietType] ?? map['Cân bằng']!;
}

interface FallbackDish {
  name: string;
  cal: number;
  p: number;
  c: number;
  f: number;
  note?: string;
}

function getFallbackPoolsByDiet(dietType: string): {
  baselineDailyKcal: number;
  breakfast: FallbackDish[];
  lunch: FallbackDish[];
  dinner: FallbackDish[];
} {
  if (dietType === 'Chay') {
    return {
      baselineDailyKcal: 1650,
      breakfast: [
        { name: 'Cháo yến mạch nấm hương + sữa đậu nành không đường', cal: 390, p: 18, c: 56, f: 10, note: 'Đủ đạm thực vật và chất xơ hòa tan' },
        { name: 'Bún riêu chay đậu hũ cà chua (1 tô vừa)', cal: 420, p: 19, c: 60, f: 11, note: 'Dùng nước dùng rau củ ngọt thanh' },
        { name: 'Bánh mì nguyên cám kẹp bơ sáp & nấm áp chảo', cal: 410, p: 15, c: 52, f: 16, note: 'Giàu chất béo không bão hòa tốt' },
        { name: 'Phở chay nấm đông cô đậu hũ (1 tô vừa)', cal: 400, p: 18, c: 58, f: 10, note: 'Thêm rau thơm và giá trụng tăng chất xơ' },
      ],
      lunch: [
        { name: 'Cơm gạo lứt + Đậu hũ kho nấm đông cô + Canh cải thảo', cal: 640, p: 28, c: 88, f: 18, note: 'Kho nhạt bằng nước tương ít muối' },
        { name: 'Cơm chay thập cẩm + Tempeh áp chảo + Bông cải luộc', cal: 660, p: 32, c: 84, f: 20, note: 'Tempeh cung cấp đạm thực vật hoàn chỉnh' },
        { name: 'Bún trộn đậu hũ nướng sả + Đậu phộng rang + Rau sống', cal: 610, p: 25, c: 82, f: 19, note: 'Dùng nước tương chanh tỏi ớt ít đường' },
        { name: 'Mì Quảng chay nấm đùi gà & đậu xanh + Rau sống', cal: 630, p: 24, c: 86, f: 18, note: 'Nước nhưn béo nhẹ từ đậu phộng xay' },
      ],
      dinner: [
        { name: 'Canh chua chay nấm đậu hũ + 1/2 chén cơm gạo lứt', cal: 490, p: 22, c: 66, f: 14, note: 'Thanh mát dễ tiêu hóa buổi tối' },
        { name: 'Đậu hũ non sốt nấm cà chua + Rau muống luộc', cal: 470, p: 24, c: 54, f: 16, note: 'Ưu tiên nấu ít dầu thực vật' },
        { name: 'Salad đậu gà, quả bơ, dưa leo & hạt óc chó sốt mè', cal: 510, p: 20, c: 50, f: 24, note: 'No lâu nhờ chất xơ và chất béo tốt' },
        { name: 'Súp bí đỏ đậu lăng đỏ + Đậu hũ nướng nồi chiên', cal: 480, p: 23, c: 62, f: 14, note: 'Giàu vitamin A và đạm dễ hấp thu' },
      ],
    };
  }

  if (dietType === 'Keto' || dietType === 'Low-carb') {
    const isKeto = dietType === 'Keto';
    return {
      baselineDailyKcal: 1700,
      breakfast: [
        { name: 'Trứng ốp la 2 quả + 1/2 quả bơ sáp + Rau bina áp chảo', cal: 440, p: 20, c: isKeto ? 8 : 14, f: 35, note: 'Áp chảo bằng dầu ô liu hoặc bơ lạt' },
        { name: 'Trứng cuộn phô mai & nấm hương + Dưa leo tươi', cal: 420, p: 24, c: isKeto ? 7 : 12, f: 32, note: 'Năng lượng ổn định không tăng đường huyết' },
        { name: 'Ức gà xé salad rau xanh + Dầu ô liu + Hạt hạnh nhân', cal: 430, p: 32, c: isKeto ? 8 : 15, f: 28, note: 'Không dùng sốt chứa đường' },
        { name: 'Cá hồi áp chảo 120g + Măng tây xào tỏi bơ', cal: 460, p: 30, c: isKeto ? 6 : 12, f: 34, note: 'Giàu Omega-3 tốt cho tim mạch' },
      ],
      lunch: [
        { name: 'Thăn bò áp chảo 160g + Bông cải xanh xào dầu ô liu', cal: 650, p: 44, c: isKeto ? 10 : 18, f: 46, note: 'Không ăn kèm cơm, tăng lượng rau xanh' },
        { name: 'Đùi gà nướng thảo mộc nồi chiên không dầu + Salad bơ', cal: 660, p: 42, c: isKeto ? 9 : 16, f: 48, note: 'Nướng 180°C 18 phút không tẩm đường' },
        { name: 'Cá thu áp chảo sốt chanh bơ 160g + Cải thìa luộc', cal: 640, p: 40, c: isKeto ? 8 : 15, f: 48, note: 'Giữ nguyên chất béo tự nhiên từ cá biển' },
        { name: 'Thịt nạc vai nướng sả tỏi 160g + Canh cải cúc thịt bằm', cal: 630, p: 42, c: isKeto ? 9 : 16, f: 44, note: 'Ướp gia vị không đường' },
      ],
      dinner: [
        { name: 'Cá lóc hấp gừng hành 150g + Bí ngòi áp chảo dầu ô liu', cal: 520, p: 38, c: isKeto ? 9 : 16, f: 36, note: 'Dễ tiêu hóa, giàu đạm nạc' },
        { name: 'Tôm sú hấp sả 180g + Salad cải xoăn & trứng luộc', cal: 510, p: 42, c: isKeto ? 8 : 14, f: 32, note: 'Chấm muối tiêu chanh ớt ít đường' },
        { name: 'Lẩu gà lá é không bún (nhiều rau xanh & nấm tươi)', cal: 540, p: 40, c: isKeto ? 10 : 18, f: 36, note: 'Bỏ qua tinh bột, ăn nhiều rau nấm' },
        { name: 'Thịt bò xào cần tây nấm hương + Canh rong biển đậu phụ', cal: 530, p: 39, c: isKeto ? 10 : 18, f: 35, note: 'Xào nhanh lửa lớn giữ độ giòn' },
      ],
    };
  }

  return {
    baselineDailyKcal: 1850,
    breakfast: [
      { name: 'Phở bò tái ít bánh phở + Rau thơm (1 tô vừa)', cal: 460, p: 28, c: 56, f: 13, note: 'Hớt bớt váng mỡ trên nước dùng' },
      { name: 'Bánh mì nguyên cám trứng ốp la 2 quả + Dưa leo', cal: 430, p: 22, c: 48, f: 16, note: 'Áp chảo chống dính với 1 thìa nhỏ dầu' },
      { name: 'Cháo gà ta xé phay + Hành gừng (1 tô lớn)', cal: 400, p: 26, c: 52, f: 9, note: 'Ấm bụng, dễ tiêu hóa buổi sáng' },
      { name: 'Bún riêu cua đậu phụ + Rau sống (1 tô vừa)', cal: 450, p: 24, c: 54, f: 14, note: 'Bổ sung canxi tự nhiên từ cua đồng' },
      { name: 'Hủ tiếu Nam Vang tôm thịt nạc (1 tô vừa)', cal: 460, p: 26, c: 58, f: 13, note: 'Ăn nhiều giá trụng và hẹ' },
      { name: 'Bánh cuốn nhân thịt mộc nhĩ + Chả lụa 50g', cal: 420, p: 20, c: 56, f: 12, note: 'Pha nước chấm chua ngọt vừa miệng' },
    ],
    lunch: [
      { name: 'Cơm gạo lứt 1 chén + Ức gà nướng mật ong 150g + Canh bí đao', cal: 680, p: 44, c: 82, f: 18, note: 'Nướng nồi chiên không dầu 180°C 15 phút' },
      { name: 'Cơm trắng 1 chén + Cá hồi áp chảo 140g + Bông cải xanh luộc', cal: 710, p: 40, c: 76, f: 26, note: 'Giàu Omega-3 và chất xơ' },
      { name: 'Bún chả thịt nạc nướng 150g + Đu đủ cà rốt + Rau sống', cal: 690, p: 38, c: 84, f: 21, note: 'Chọn thịt nạc vai ít mỡ' },
      { name: 'Cơm gạo lứt 1 chén + Bò lúc lắc ớt chuông 150g + Canh rau ngót', cal: 700, p: 42, c: 78, f: 22, note: 'Xào lửa lớn 3 phút để bò mềm ngọt' },
      { name: 'Cơm tấm sườn cốt lết nướng 140g + Trứng ốp la + Đồ chua', cal: 740, p: 40, c: 88, f: 24, note: 'Hạn chế mỡ hành, tăng dưa leo cà chua' },
      { name: 'Mì Quảng tôm thịt gà nạc + Rau sống tổng hợp', cal: 670, p: 36, c: 82, f: 20, note: 'Cân bằng tinh bột, đạm và rau xanh' },
    ],
    dinner: [
      { name: 'Canh chua cá lóc 150g + 2/3 chén cơm + Rau muống luộc', cal: 560, p: 36, c: 68, f: 15, note: 'Bữa tối thanh mát, nhẹ bụng' },
      { name: 'Gà kho gừng 140g + Bông cải luộc + 2/3 chén cơm gạo lứt', cal: 580, p: 38, c: 66, f: 16, note: 'Kho ít dầu và ít đường' },
      { name: 'Cá thu kho cà chua 140g + Canh rau cải xanh + 2/3 chén cơm', cal: 570, p: 35, c: 64, f: 18, note: 'Cung cấp đạm cá dễ hấp thu' },
      { name: 'Tôm rim nhạt 150g + Canh mướp mồng tơi + 2/3 chén cơm', cal: 540, p: 36, c: 66, f: 13, note: 'Giàu đạm ít chất béo bão hòa' },
      { name: 'Đậu hũ nhồi thịt nạc sốt cà + Canh bí đỏ + 2/3 chén cơm', cal: 560, p: 32, c: 68, f: 17, note: 'Kết hợp đạm động vật và thực vật' },
      { name: 'Gỏi cuốn tôm thịt 5 cuốn + Súp nấm gà xé (1 chén)', cal: 550, p: 34, c: 70, f: 14, note: 'Nhẹ bụng, giàu rau sống tươi' },
    ],
  };
}
