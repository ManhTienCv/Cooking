import { Flame, Drumstick, Wheat, Droplets } from 'lucide-react';
import { Reveal } from '../motion/ScrollReveal';

interface NutritionBoxProps {
  nutrition: {
    calories?: number | string | null;
    protein?: number | string | null;
    carbs?: number | string | null;
    fat?: number | string | null;
  };
  servings?: number | null;
}

function parsePositiveMetric(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

export default function NutritionBox({ nutrition, servings }: NutritionBoxProps) {
  const calories = parsePositiveMetric(nutrition.calories);
  const protein = parsePositiveMetric(nutrition.protein);
  const carbs = parsePositiveMetric(nutrition.carbs);
  const fat = parsePositiveMetric(nutrition.fat);

  const items = [
    { icon: Flame, label: 'Calories', value: calories, unit: 'kcal', color: 'text-orange-500 bg-orange-50 dark:bg-orange-500/10' },
    { icon: Drumstick, label: 'Protein', value: protein, unit: 'g', color: 'text-red-500 bg-red-50 dark:bg-red-500/10' },
    { icon: Wheat, label: 'Carbs', value: carbs, unit: 'g', color: 'text-amber-600 bg-amber-50 dark:bg-amber-500/10' },
    { icon: Droplets, label: 'Fat', value: fat, unit: 'g', color: 'text-blue-500 bg-blue-50 dark:bg-blue-500/10' },
  ].filter((item): item is typeof item & { value: number } => item.value !== null);

  return (
    <Reveal y={18} delay={0.03}>
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 shadow-lg border border-gray-100 dark:border-slate-700">
        <div className="flex items-center justify-between gap-2 mb-4">
          <h3 className="text-lg font-bold text-black dark:text-white flex items-center gap-2">
            <Flame className="h-5 w-5 text-orange-500" />
            Thông tin dinh dưỡng
          </h3>
          {servings != null && servings > 0 && (
            <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
              {servings} khẩu phần
            </span>
          )}
        </div>
        {items.length > 0 ? (
          <div className={`grid gap-3 ${items.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
            {items.map(({ icon: Icon, label, value, unit, color }) => (
              <div key={label} className={`${color} rounded-xl p-3 text-center`}>
                <Icon className="h-5 w-5 mx-auto mb-1" />
                <p className="text-lg font-bold">
                  {value}
                  <span className="text-xs font-normal ml-0.5">{unit}</span>
                </p>
                <p className="text-xs opacity-70">{label}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-slate-900/60 rounded-xl px-4 py-3 text-center">
            Chưa cập nhật chỉ số dinh dưỡng cho công thức này.
          </p>
        )}
      </div>
    </Reveal>
  );
}
