import { useState, useEffect, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Clock, User, Eye, ArrowLeft, ArrowRight, Bookmark, BookmarkCheck, ChefHat, ShoppingBag, Star } from 'lucide-react';
import { Skeleton } from '../../components/ui/Skeleton';
import { apiFetch, apiJson } from '../../lib/api';
import ImageWithFallback from '../../lib/ImageWithFallback';
import AuthModal from '../../components/AuthModal';
import { HeroEnter, Reveal } from '../../components/motion/ScrollReveal';
import { AUTH_CHANGE_EVENT } from '../../lib/authEvents';
import RecipeInstructions from '../../components/recipes/RecipeInstructions';
import IngredientList from '../../components/recipes/IngredientList';
import NutritionBox from '../../components/recipes/NutritionBox';
import { RecipeToKitchenBanner } from '../../components/common/CrossPromotionBanners';

interface RecipeRow {
  id: number;
  title: string;
  description?: string | null;
  ingredients?: string | null;
  instructions?: string | null;
  difficulty?: string | null;
  cooking_time?: number | null;
  servings?: number | null;
  calories?: number | string | null;
  protein?: number | string | null;
  carbs?: number | string | null;
  fat?: number | string | null;
  views?: number | null;
  image_url?: string | null;
  category_name?: string | null;
  author_id?: number | null;
  author_name?: string | null;
  author_avatar?: string | null;
  created_at?: string | null;
}

interface RecommendedProduct {
  id: number;
  product_id?: number;
  name: string;
  slug: string;
  price: number;
  sale_price?: number | null;
  main_image?: string | null;
  image_url?: string | null;
  usage_note?: string | null;
  rating?: number | null;
}

function formatPriceVnd(value: number): string {
  return `${Math.round(Number(value) || 0).toLocaleString('vi-VN')}đ`;
}

function splitLines(text: string | null | undefined): string[] {
  if (!text) return [];
  return text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/** Phân tích thời gian từ bước nấu (VD: "Luộc 15 phút" -> 15) */
function extractMinutes(step: string): number | null {
  const match = step.match(/(\d+)\s*(phút|minutes?|mins?)/i);
  return match ? Number(match[1]) : null;
}

export default function RecipeDetail() {
  const { id } = useParams();
  const [isSaved, setIsSaved] = useState(false);
  const [recipe, setRecipe] = useState<RecipeRow | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [shopProducts, setShopProducts] = useState<RecommendedProduct[]>([]);
  const [shopReason, setShopReason] = useState<string>('');

  // Ingredient checklist
  const [checkedIngredients, setCheckedIngredients] = useState<Set<number>>(new Set());

  // Cooking mode timer
  const [activeTimer, setActiveTimer] = useState<{ step: number; seconds: number } | null>(null);

  const loadRecipe = useCallback(async () => {
    if (!id) return;
    setIsLoading(true);

    const [meResult, recipeResult] = await Promise.allSettled([
      apiJson<{ authenticated: boolean; user?: { id: number } }>('/api/auth/me'),
      apiJson<{ recipe: RecipeRow; isSaved?: boolean }>(`/api/recipes/${id}`),
    ]);

    if (meResult.status === 'fulfilled') {
      setIsAuthenticated(Boolean(meResult.value.authenticated));
    } else {
      setIsAuthenticated(false);
    }

    if (recipeResult.status === 'fulfilled' && recipeResult.value.recipe) {
      setRecipe(recipeResult.value.recipe);
      setIsSaved(Boolean(recipeResult.value.isSaved));
      void apiFetch(`/api/recipes/${id}/view`, { method: 'POST' }).catch(() => {});
    } else {
      setRecipe(null);
      setIsSaved(false);
    }

    setIsLoading(false);
  }, [id]);

  useEffect(() => { void loadRecipe(); }, [loadRecipe]);

  // Tải sản phẩm gắn thẻ cho công thức (ưu tiên tagged-products, fallback gợi ý AI từ KitchenCook)
  useEffect(() => {
    if (!recipe?.id) {
      setShopProducts([]);
      setShopReason('');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const tagged = await apiJson<{ products?: RecommendedProduct[] }>(`/api/recipes/${recipe.id}/tagged-products`);
        if (!cancelled && Array.isArray(tagged.products) && tagged.products.length > 0) {
          setShopProducts(tagged.products.slice(0, 4));
          setShopReason('Dụng cụ & nguyên liệu được gắn trực tiếp cho công thức này');
          return;
        }
      } catch {
        // Fallback sang gợi ý tự động
      }

      try {
        const params = new URLSearchParams({
          recipe_title: recipe.title,
          ingredients: (recipe.ingredients ?? '').slice(0, 400),
          context: 'recipe_detail',
        });
        const rec = await apiJson<{ recommendations?: RecommendedProduct[]; reason?: string }>(
          `/api/marketplace/smart/recommend?${params.toString()}`
        );
        if (!cancelled && Array.isArray(rec.recommendations) && rec.recommendations.length > 0) {
          setShopProducts(rec.recommendations.slice(0, 4));
          setShopReason(rec.reason || 'Gợi ý dụng cụ bếp & nguyên liệu từ KitchenCook');
          return;
        }
      } catch {
        // Fallback về RecipeToKitchenBanner bên dưới
      }

      if (!cancelled) {
        setShopProducts([]);
        setShopReason('');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [recipe?.id, recipe?.title, recipe?.ingredients]);

  useEffect(() => {
    if (recipe?.title) {
      document.title = `${recipe.title} | CookingBoy`;
    }
  }, [recipe?.title]);

  useEffect(() => {
    const handleAuthChanged = () => {
      void loadRecipe();
    };
    window.addEventListener(AUTH_CHANGE_EVENT, handleAuthChanged);
    return () => window.removeEventListener(AUTH_CHANGE_EVENT, handleAuthChanged);
  }, [loadRecipe]);

  // Timer countdown
  useEffect(() => {
    if (!activeTimer || activeTimer.seconds <= 0) return;
    const interval = setInterval(() => {
      setActiveTimer(prev => {
        if (!prev || prev.seconds <= 1) { clearInterval(interval); return null; }
        return { ...prev, seconds: prev.seconds - 1 };
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [activeTimer]);

  const toggleIngredient = (index: number) => {
    setCheckedIngredients(prev => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index); else next.add(index);
      return next;
    });
  };

  const handleSaveToggle = async () => {
    if (!recipe?.id) return;
    if (!isAuthenticated) {
      setIsAuthOpen(true);
      return;
    }
    try {
      const data = await apiJson<{ saved: boolean }>('/api/recipes/toggle-save', {
        method: 'POST', body: JSON.stringify({ id: recipe.id }),
      });
      setIsSaved(data.saved);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401) {
        setIsAuthenticated(false);
        setIsAuthOpen(true);
      }
    }
  };

  const getDiffBadge = (d: string) => {
    const map: Record<string, string> = {
      'Dễ': 'bg-emerald-500/90 text-white ring-1 ring-emerald-300/60 shadow-sm dark:bg-emerald-400/20 dark:text-emerald-100 dark:ring-emerald-300/30',
      'Trung bình': 'bg-amber-500/90 text-white ring-1 ring-amber-300/60 shadow-sm dark:bg-amber-400/20 dark:text-amber-100 dark:ring-amber-300/30',
      'Khó': 'bg-rose-500/90 text-white ring-1 ring-rose-300/60 shadow-sm dark:bg-rose-400/20 dark:text-rose-100 dark:ring-rose-300/30',
    };
    return map[d] ?? 'bg-slate-500/80 text-white ring-1 ring-slate-300/60 shadow-sm dark:bg-slate-400/20 dark:text-slate-100 dark:ring-slate-300/30';
  };

  const formatTimer = (s: number) => `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;

  if (isLoading) {
    return (
      <main className="min-h-screen bg-gradient-to-br from-gray-50 to-white dark:from-slate-950 dark:to-slate-900 transition-colors">
        <div className="relative h-96 overflow-hidden"><Skeleton className="w-full h-full rounded-none" /></div>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2 space-y-8">
              <Skeleton className="h-40 w-full rounded-2xl" />
              <Skeleton className="h-64 w-full rounded-2xl" />
            </div>
            <div className="space-y-6">
              <Skeleton className="h-32 w-full rounded-2xl" />
              <Skeleton className="h-48 w-full rounded-2xl" />
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (!recipe) {
    return (
      <main className="min-h-screen pt-16 pb-20 bg-gradient-to-br from-gray-50 to-white dark:from-slate-950 dark:to-slate-900 flex flex-col items-center justify-center text-center">
        <ChefHat className="h-24 w-24 text-gray-300 dark:text-slate-600 mb-6" />
        <h2 className="text-3xl font-bold text-gray-800 dark:text-white mb-2">Không tìm thấy công thức</h2>
        <p className="text-gray-500 dark:text-gray-400 mb-8 max-w-md">Công thức này có thể đã bị xóa hoặc đường dẫn không chính xác.</p>
        <Link to="/recipes" className="bg-black dark:bg-white text-white dark:text-black px-8 py-3 rounded-full hover:opacity-80 transition-opacity inline-flex items-center space-x-2 font-medium">
          <ArrowLeft className="h-5 w-5" />
          <span>Quay lại danh sách</span>
        </Link>
      </main>
    );
  }

  const diff = recipe.difficulty ?? 'Trung bình';
  const instructionLines = splitLines(recipe.instructions);
  const ingredientLines = splitLines(recipe.ingredients);

  const nutrition = {
    calories: recipe.calories,
    protein: recipe.protein,
    carbs: recipe.carbs,
    fat: recipe.fat,
  };

  return (
    <main className="min-h-screen bg-gradient-to-br from-gray-50 to-white dark:from-slate-950 dark:to-slate-900 transition-colors duration-300">

      {/* ── Hero Banner ── */}
      <div className="relative h-[28rem] md:h-[32rem] overflow-hidden">
        <ImageWithFallback src={recipe.image_url || '/assets/images/vietnam1.jpg'} alt={recipe.title} className="block w-full h-full object-cover scale-105 hover:scale-100 transition-transform duration-[3000ms]" />
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 to-transparent" />
        </div>

        <HeroEnter className="absolute bottom-8 left-6 md:left-10 right-6 text-white z-10">
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <span className="inline-flex items-center bg-amber-400/90 text-black px-3 h-7 rounded-full text-xs font-bold uppercase tracking-wider">
              {recipe.category_name ?? '—'}
            </span>
            <span className={`${getDiffBadge(diff)} inline-flex items-center h-7 px-3 rounded-full text-xs font-bold badge-grain`}>
              {diff}
            </span>
          </div>
          <h1 className="text-4xl md:text-5xl font-serif font-black leading-tight drop-shadow-lg mb-3">{recipe.title}</h1>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-white/80">
            <span className="flex items-center gap-1"><Clock className="h-4 w-4" />{recipe.cooking_time != null ? `${recipe.cooking_time} phút` : '—'}</span>
            <span className="flex items-center gap-1"><User className="h-4 w-4" />{recipe.author_name ?? '—'}</span>
            <span className="flex items-center gap-1"><Eye className="h-4 w-4" />{recipe.views ?? 0} lượt xem</span>
          </div>
        </HeroEnter>

        {/* Top actions */}
        <div className="absolute top-4 left-4 z-50">
          <Link to="/recipes" className="bg-white/80 backdrop-blur-md text-black px-4 py-2 rounded-full hover:bg-white transition-colors flex items-center text-sm font-medium shadow-sm">
            <ArrowLeft className="h-4 w-4 mr-1.5" /> Quay lại
          </Link>
        </div>
        <div className="absolute top-4 right-4 z-50">
          <button onClick={() => void handleSaveToggle()} className="bg-white/80 backdrop-blur-md text-black px-4 py-2 rounded-full hover:bg-white transition-colors flex items-center gap-2 text-sm font-medium shadow-sm cursor-pointer">
            {isSaved ? <BookmarkCheck className="h-4 w-4 fill-current text-amber-400" /> : <Bookmark className="h-4 w-4" />}
            <span>{isSaved ? 'Đã lưu' : 'Lưu'}</span>
          </button>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">

          {/* ── Main column ── */}
          <div className="lg:col-span-2 space-y-8">

            {/* Description */}
            {recipe.description && (
              <Reveal y={18}>
                <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 shadow-lg border border-gray-100 dark:border-slate-700">
                  <h2 className="text-2xl font-serif font-bold text-black dark:text-white mb-4">Mô tả</h2>
                  <p className="text-gray-700 dark:text-gray-300 leading-relaxed">{recipe.description}</p>
                </div>
              </Reveal>
            )}

            <RecipeInstructions
              instructions={instructionLines}
              activeTimer={activeTimer}
              onStartTimer={(step, seconds) => setActiveTimer({ step, seconds })}
              formatTimer={formatTimer}
              extractMinutes={extractMinutes}
            />
          </div>

          {/* ── Sidebar ── */}
          <div className="space-y-6">

            <NutritionBox nutrition={nutrition} servings={recipe.servings} />

            <IngredientList
              ingredients={ingredientLines}
              checkedIngredients={checkedIngredients}
              onToggleIngredient={toggleIngredient}
            />

            {/* Author */}
            <Reveal y={18} delay={0.08}>
              <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 shadow-lg border border-gray-100 dark:border-slate-700">
                <h3 className="text-lg font-bold text-black dark:text-white mb-4">Tác giả</h3>
                <div className="flex items-center gap-3">
                  {recipe.author_avatar ? (
                    <ImageWithFallback src={recipe.author_avatar} alt={recipe.author_name ?? ''} className="w-12 h-12 rounded-full object-cover ring-2 ring-amber-400/50" />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-gradient-to-br from-amber-400 to-orange-500 flex items-center justify-center">
                      <User className="h-6 w-6 text-white" />
                    </div>
                  )}
                  <div>
                    <p className="font-semibold text-black dark:text-white">{recipe.author_name ?? '—'}</p>
                    <p className="text-sm text-amber-600 dark:text-amber-400">
                      {recipe.author_id ? (
                        <Link to={`/creator/${recipe.author_id}`}>Xem trang cá nhân →</Link>
                      ) : (
                        'Người đóng góp'
                      )}
                    </p>
                  </div>
                </div>
              </div>
            </Reveal>

            {/* Info */}
            <Reveal y={18} delay={0.1}>
              <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 shadow-lg border border-gray-100 dark:border-slate-700">
                <h3 className="text-lg font-bold text-black dark:text-white mb-4">Thông tin</h3>
                <div className="space-y-3 text-sm">
                  {[
                    ['Danh mục', recipe.category_name ?? '—'],
                    ['Độ khó', diff],
                    ['Thời gian', recipe.cooking_time != null ? `${recipe.cooking_time} phút` : '—'],
                    ['Ngày đăng', recipe.created_at ? String(recipe.created_at).slice(0, 10) : '—'],
                  ].map(([label, value]) => (
                    <div key={label} className="flex justify-between">
                      <span className="text-gray-500 dark:text-gray-400">{label}</span>
                      <span className="font-semibold text-black dark:text-white">{value}</span>
                    </div>
                  ))}
                </div>
              </div>
            </Reveal>
          </div>
        </div>

        {/* Cross-Promotion: Recipe -> Shop (tagged products / gợi ý KitchenCook) */}
        <div className="mt-12">
          {shopProducts.length > 0 ? (
            <Reveal y={18}>
              <section className="rounded-3xl bg-[#FAF7F2] dark:bg-slate-800/90 border border-stone-200 dark:border-slate-700 p-6 sm:p-8 shadow-xs">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
                  <div>
                    <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 mb-1.5">
                      <ShoppingBag className="w-4 h-4" />
                      KitchenCook Store
                    </div>
                    <h2 className="text-2xl font-serif font-bold text-slate-900 dark:text-white">
                      Dụng cụ &amp; nguyên liệu cho món này
                    </h2>
                    {shopReason && (
                      <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">{shopReason}</p>
                    )}
                  </div>
                  <Link
                    to="/shop"
                    className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white hover:text-amber-600 dark:hover:text-amber-400 transition-colors shrink-0"
                  >
                    Xem thêm tại KitchenCook
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {shopProducts.map((product) => {
                    const effectivePrice =
                      product.sale_price != null && Number(product.sale_price) > 0 && Number(product.sale_price) < Number(product.price)
                        ? Number(product.sale_price)
                        : Number(product.price);
                    const hasDiscount = effectivePrice < Number(product.price);
                    const productImage = product.main_image || product.image_url || '/assets/images/vietnam1.jpg';

                    return (
                      <Link
                        key={product.product_id ?? product.id}
                        to={`/shop/${product.slug}`}
                        onClick={() => {
                          try {
                            sessionStorage.setItem('cook_ref_recipe_id', String(recipe.id));
                          } catch {
                            // Ignore storage error in private mode
                          }
                        }}
                        className="group bg-white dark:bg-slate-900/70 rounded-2xl border border-stone-200/80 dark:border-slate-700 overflow-hidden hover:shadow-md transition-all flex flex-col"
                      >
                        <div className="aspect-[4/3] bg-stone-100 dark:bg-slate-800 overflow-hidden">
                          <ImageWithFallback
                            src={productImage}
                            alt={product.name}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                        </div>
                        <div className="p-4 flex flex-col flex-1 justify-between gap-2">
                          <div>
                            <h3 className="font-semibold text-sm text-slate-900 dark:text-white line-clamp-2 group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                              {product.name}
                            </h3>
                            {product.usage_note && (
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                                {product.usage_note}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-stone-100 dark:border-slate-800">
                            <div className="flex items-baseline gap-1.5">
                              <span className="text-sm font-bold text-slate-900 dark:text-white">
                                {formatPriceVnd(effectivePrice)}
                              </span>
                              {hasDiscount && (
                                <span className="text-xs text-slate-400 line-through">
                                  {formatPriceVnd(product.price)}
                                </span>
                              )}
                            </div>
                            {product.rating != null && Number(product.rating) > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-xs font-medium text-amber-500">
                                <Star className="w-3.5 h-3.5 fill-current" />
                                {Number(product.rating).toFixed(1)}
                              </span>
                            )}
                          </div>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </section>
            </Reveal>
          ) : (
            <RecipeToKitchenBanner />
          )}
        </div>
      </div>

      <AuthModal isOpen={isAuthOpen} onClose={() => setIsAuthOpen(false)} />
    </main>
  );
}
