import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Sparkles, Loader2 } from 'lucide-react';
import { apiJson } from '../../lib/api';

interface CreatePlanModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => Promise<void>;
  defaultDates: { today: string; nextWeek: string };
}

interface AiCalorieSuggestion {
  target_calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  notes: string;
  source: string;
}

export default function CreatePlanModal({ isOpen, onClose, onSuccess, defaultDates }: CreatePlanModalProps) {
  const [isSubmittingPlan, setIsSubmittingPlan] = useState(false);
  const [isSuggestingCalories, setIsSuggestingCalories] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiSuggestion, setAiSuggestion] = useState<AiCalorieSuggestion | null>(null);

  const [planForm, setPlanForm] = useState(() => ({
    name: '',
    description: '',
    startDate: defaultDates.today,
    endDate: defaultDates.nextWeek,
    dietType: '',
    targetCalories: '',
    age: '',
    heightCm: '',
    weightKg: '',
    gender: 'female',
    activityLevel: 'light',
    goal: 'maintain',
  }));

  // Đóng modal khi nhấn ESC
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSuggestCalories = async () => {
    setAiError(null);
    const age = Number(planForm.age);
    const heightCm = Number(planForm.heightCm);
    const weightKg = Number(planForm.weightKg);

    if (!Number.isFinite(age) || age < 10 || age > 120) {
      setAiError('Vui lòng nhập tuổi hợp lệ (10–120).');
      return;
    }
    if (!Number.isFinite(heightCm) || heightCm < 100 || heightCm > 250) {
      setAiError('Vui lòng nhập chiều cao hợp lệ (100–250 cm).');
      return;
    }
    if (!Number.isFinite(weightKg) || weightKg < 25 || weightKg > 300) {
      setAiError('Vui lòng nhập cân nặng hợp lệ (25–300 kg).');
      return;
    }

    setIsSuggestingCalories(true);
    try {
      const res = await apiJson<{ success: boolean; data?: AiCalorieSuggestion; message?: string }>(
        '/api/health/ai/calorie-target',
        {
          method: 'POST',
          body: JSON.stringify({
            age,
            height_cm: heightCm,
            weight_kg: weightKg,
            gender: planForm.gender,
            activity_level: planForm.activityLevel,
            goal: planForm.goal,
            diet_type: planForm.dietType || 'Cân bằng',
          }),
        }
      );

      if (res.success && res.data?.target_calories) {
        setAiSuggestion(res.data);
        setPlanForm((prev) => ({
          ...prev,
          targetCalories: String(res.data!.target_calories),
        }));
      } else {
        setAiError(res.message || 'Không thể gợi ý calo lúc này.');
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Không thể kết nối AI gợi ý calo.');
    } finally {
      setIsSuggestingCalories(false);
    }
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setPlanError(null);

    if (!planForm.name.trim()) {
      setPlanError('Vui lòng nhập tên kế hoạch.');
      return;
    }
    if (!planForm.startDate || !planForm.endDate) {
      setPlanError('Vui lòng chọn ngày bắt đầu và kết thúc.');
      return;
    }
    if (planForm.endDate < planForm.startDate) {
      setPlanError('Ngày kết thúc phải sau ngày bắt đầu.');
      return;
    }
    if (!planForm.dietType) {
      setPlanError('Vui lòng chọn chế độ ăn.');
      return;
    }

    const days = Math.max(
      1,
      Math.ceil((new Date(planForm.endDate).getTime() - new Date(planForm.startDate).getTime()) / (24 * 60 * 60 * 1000)) + 1
    );

    setIsSubmittingPlan(true);
    try {
      await apiJson<{ success: boolean; id: number; aiMessage?: string }>('/api/health/plans', {
        method: 'POST',
        body: JSON.stringify({
          name: planForm.name.trim(),
          description: planForm.description.trim(),
          start_date: planForm.startDate,
          end_date: planForm.endDate,
          diet_type: planForm.dietType,
          target_calories: planForm.targetCalories ? Number(planForm.targetCalories) : 0,
          meal_count: days * 3,
        }),
      });

      setPlanForm({
        name: '',
        description: '',
        startDate: defaultDates.today,
        endDate: defaultDates.nextWeek,
        dietType: '',
        targetCalories: '',
        age: '',
        heightCm: '',
        weightKg: '',
        gender: 'female',
        activityLevel: 'light',
        goal: 'maintain',
      });
      setAiSuggestion(null);
      setAiError(null);
      await onSuccess();
    } catch (err) {
      setPlanError(err instanceof Error ? err.message : 'Không thể tạo kế hoạch.');
    } finally {
      setIsSubmittingPlan(false);
    }
  };

  const inputClass =
    'w-full px-4 py-2.5 border border-gray-300 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-black dark:focus:border-amber-400 focus:ring-2 focus:ring-black/20 dark:focus:ring-amber-400/20 transition-all';
  const labelClass = 'block text-sm font-medium text-gray-700 dark:text-slate-200 mb-2';

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] bg-black/60 backdrop-blur-sm flex items-center justify-center px-4 py-8 cursor-pointer"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 border border-gray-100 dark:border-slate-700 rounded-2xl w-full max-w-xl max-h-[85vh] overflow-hidden flex flex-col my-4 shadow-2xl cursor-default"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-center p-6 border-b border-gray-200 dark:border-slate-700">
          <h3 className="text-2xl font-bold text-black dark:text-white">Tạo kế hoạch mới</h3>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-500 dark:text-slate-400 hover:text-black dark:hover:text-white transition-colors cursor-pointer"
            aria-label="Đóng"
          >
            <X className="h-6 w-6" />
          </button>
        </div>

        <div className="overflow-y-auto flex-1 p-6">
          <form className="space-y-4" onSubmit={handleCreatePlan}>
            <div>
              <label className={labelClass}>Tên kế hoạch</label>
              <input
                type="text"
                value={planForm.name}
                onChange={(e) => setPlanForm((prev) => ({ ...prev, name: e.target.value }))}
                required
                className={inputClass}
                placeholder="Ví dụ: Kế hoạch tuần này"
              />
            </div>

            <div>
              <label className={labelClass}>Mô tả</label>
              <textarea
                value={planForm.description}
                onChange={(e) => setPlanForm((prev) => ({ ...prev, description: e.target.value }))}
                className={inputClass}
                rows={3}
                placeholder="Mô tả về kế hoạch của bạn"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className={labelClass}>Ngày bắt đầu</label>
                <input
                  type="date"
                  value={planForm.startDate}
                  onChange={(e) => setPlanForm((prev) => ({ ...prev, startDate: e.target.value }))}
                  required
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>Ngày kết thúc</label>
                <input
                  type="date"
                  value={planForm.endDate}
                  onChange={(e) => setPlanForm((prev) => ({ ...prev, endDate: e.target.value }))}
                  required
                  className={inputClass}
                />
              </div>
            </div>

            <div>
              <label className={labelClass}>Chế độ ăn</label>
              <select
                value={planForm.dietType}
                onChange={(e) => setPlanForm((prev) => ({ ...prev, dietType: e.target.value }))}
                className={inputClass}
                required
              >
                <option value="">-- Chọn chế độ ăn --</option>
                <option value="Cân bằng">Cân bằng</option>
                <option value="Giảm cân">Giảm cân</option>
                <option value="Tăng cân">Tăng cân</option>
                <option value="Chay">Chay</option>
                <option value="Keto">Keto</option>
                <option value="Low-carb">Low-carb</option>
                <option value="High-protein">High-protein</option>
              </select>
            </div>

            {/* Trợ lý AI gợi ý mục tiêu Calo từ chỉ số cơ thể */}
            <div className="rounded-2xl border border-amber-200/80 dark:border-amber-500/30 bg-amber-50/60 dark:bg-amber-950/20 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  <span className="text-sm font-bold text-gray-900 dark:text-white">Gợi ý Calo AI từ chỉ số cơ thể</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSuggestCalories()}
                  disabled={isSuggestingCalories}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {isSuggestingCalories ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Đang tính...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      Gợi ý Calo AI
                    </>
                  )}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Tuổi</label>
                  <input
                    type="number"
                    min={10}
                    max={120}
                    value={planForm.age}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, age: e.target.value }))}
                    placeholder="25"
                    className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/30"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Cao (cm)</label>
                  <input
                    type="number"
                    min={100}
                    max={250}
                    value={planForm.heightCm}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, heightCm: e.target.value }))}
                    placeholder="168"
                    className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/30"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Nặng (kg)</label>
                  <input
                    type="number"
                    min={25}
                    max={300}
                    value={planForm.weightKg}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, weightKg: e.target.value }))}
                    placeholder="60"
                    className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/30"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Giới tính</label>
                  <select
                    value={planForm.gender}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, gender: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-400/30"
                  >
                    <option value="female">Nữ</option>
                    <option value="male">Nam</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Vận động</label>
                  <select
                    value={planForm.activityLevel}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, activityLevel: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-400/30"
                  >
                    <option value="sedentary">Ít vận động</option>
                    <option value="light">Nhẹ (1–3 buổi/tuần)</option>
                    <option value="moderate">Vừa (3–5 buổi/tuần)</option>
                    <option value="active">Năng động</option>
                    <option value="very_active">Rất năng động</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-slate-300 mb-1">Mục tiêu</label>
                  <select
                    value={planForm.goal}
                    onChange={(e) => setPlanForm((prev) => ({ ...prev, goal: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-400/30"
                  >
                    <option value="lose">Giảm cân</option>
                    <option value="maintain">Giữ cân</option>
                    <option value="gain">Tăng cân</option>
                  </select>
                </div>
              </div>

              {aiError && <p className="text-xs text-rose-600 dark:text-rose-400">{aiError}</p>}

              {aiSuggestion && (
                <div className="rounded-xl bg-white/90 dark:bg-slate-800/90 border border-amber-200/70 dark:border-slate-700 p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-amber-700 dark:text-amber-300">
                      Đề xuất: {aiSuggestion.target_calories} kcal/ngày
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-gray-100 dark:bg-slate-700 text-[10px] uppercase tracking-wider text-gray-600 dark:text-slate-300">
                      {aiSuggestion.source}
                    </span>
                  </div>
                  {(aiSuggestion.protein_g > 0 || aiSuggestion.carbs_g > 0 || aiSuggestion.fat_g > 0) && (
                    <p className="text-gray-600 dark:text-slate-300">
                      Macro tham khảo: Đạm {aiSuggestion.protein_g}g · Tinh bột {aiSuggestion.carbs_g}g · Chất béo {aiSuggestion.fat_g}g
                    </p>
                  )}
                  {aiSuggestion.notes && (
                    <p className="text-gray-500 dark:text-slate-400 leading-relaxed">{aiSuggestion.notes}</p>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className={labelClass}>Mục tiêu Calo (kcal/ngày)</label>
              <input
                type="number"
                min={1000}
                max={6000}
                value={planForm.targetCalories}
                onChange={(e) => setPlanForm((prev) => ({ ...prev, targetCalories: e.target.value }))}
                className={inputClass}
                placeholder="Ví dụ: 2000"
              />
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
                Nhập mục tiêu calo hoặc bấm &ldquo;Gợi ý Calo AI&rdquo; để AI tự động tính toán và sinh thực đơn phù hợp (tối thiểu 1000 kcal).
              </p>
            </div>

            {planError && <p className="text-sm text-rose-600 dark:text-rose-400">{planError}</p>}
            <div className="pt-4">
              <div className="flex justify-end space-x-3">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSubmittingPlan}
                  className="px-6 py-3 border border-gray-300 dark:border-slate-600 text-gray-800 dark:text-slate-200 rounded-full font-semibold hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPlan}
                  className="bg-black dark:bg-white text-white dark:text-black px-6 py-3 rounded-full font-semibold hover:bg-gray-800 dark:hover:bg-gray-200 transition-colors disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isSubmittingPlan ? 'Đang tạo...' : 'Tạo kế hoạch'}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>,
    document.body
  );
}
