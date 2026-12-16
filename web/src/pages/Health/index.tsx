import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Plus, ArrowRight, HeartPulse, ShoppingBag, CheckCircle2, Circle, Trash2, Loader2, ExternalLink } from 'lucide-react';
import { toast } from 'react-hot-toast';
import AuthModal from '../../components/AuthModal';
import { apiJson } from '../../lib/api';
import { Reveal } from '../../components/motion/ScrollReveal';
import { AUTH_CHANGE_EVENT, getAuthChangeDetail } from '../../lib/authEvents';

import HealthFeatures from '../../components/health/HealthFeatures';
import HealthTabs from '../../components/health/HealthTabs';
import HealthPlanList from '../../components/health/HealthPlanList';
import CreatePlanModal from '../../components/health/CreatePlanModal';
import NutritionDashboard from '../../components/health/NutritionDashboard';
import type { HealthPlanCard } from '../../components/health/types';
import ConfirmModal from '../../components/ui/ConfirmModal';

interface ShoppingListItem {
  id: number;
  name: string;
  quantity: string;
  checked: boolean;
}

export default function Health() {
  const [activeTab, setActiveTab] = useState('plans');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    type?: 'danger' | 'warning' | 'info';
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
    type: 'danger',
  });

  const [plans, setPlans] = useState<HealthPlanCard[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Shopping list state tied to active meal plan
  const [selectedPlanId, setSelectedPlanId] = useState<number | null>(null);
  const [shoppingList, setShoppingList] = useState<ShoppingListItem[]>([]);
  const [isLoadingShopping, setIsLoadingShopping] = useState(false);
  const [newItemName, setNewItemName] = useState('');
  const [newItemQty, setNewItemQty] = useState('');
  const [isMutatingShopping, setIsMutatingShopping] = useState(false);

  const [defaultDates] = useState(() => {
    const base = new Date();
    const today = base.toISOString().slice(0, 10);
    const end = new Date(base);
    end.setDate(end.getDate() + 7);
    const nextWeek = end.toISOString().slice(0, 10);
    return { today, nextWeek };
  });

  const loadPlans = useCallback(async () => {
    setIsLoading(true);
    try {
      const me = await apiJson<{ authenticated?: boolean }>('/api/auth/me');
      if (!me.authenticated) {
        setPlans([]);
        return;
      }
      const data = await apiJson<{
        plans: {
          id: number;
          name: string;
          description?: string;
          start_date?: string;
          end_date?: string;
          diet_type?: string;
        }[];
      }>('/api/health/plans');
      const raw = data.plans ?? [];
      setPlans(
        raw.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          dateRange: p.start_date && p.end_date ? `${String(p.start_date).slice(0, 10)} → ${String(p.end_date).slice(0, 10)}` : '',
          tag: String(p.diet_type ?? ''),
        }))
      );
    } catch {
      setPlans([]);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlans();

    const onAuthChange = (event: Event) => {
      const detail = getAuthChangeDetail(event);
      if (detail.authenticated === false) {
        setPlans([]);
        setSelectedPlanId(null);
        setShoppingList([]);
        setIsLoading(false);
        return;
      }
      void loadPlans();
    };
    window.addEventListener(AUTH_CHANGE_EVENT, onAuthChange);
    return () => window.removeEventListener(AUTH_CHANGE_EVENT, onAuthChange);
  }, [loadPlans]);

  // Đồng bộ kế hoạch đang chọn cho tab Danh sách mua sắm
  useEffect(() => {
    if (plans.length === 0) {
      setSelectedPlanId(null);
      setShoppingList([]);
      return;
    }
    setSelectedPlanId((prev) => (prev && plans.some((p) => p.id === prev) ? prev : plans[0].id));
  }, [plans]);

  const loadShoppingList = useCallback(async (planId: number) => {
    setIsLoadingShopping(true);
    try {
      const res = await apiJson<{ success: boolean; shoppingList?: ShoppingListItem[] }>('/api/health/meal-plan', {
        method: 'POST',
        body: JSON.stringify({ action: 'get_shopping_list', plan_id: planId }),
      });
      setShoppingList(Array.isArray(res.shoppingList) ? res.shoppingList : []);
    } catch {
      setShoppingList([]);
    } finally {
      setIsLoadingShopping(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'shopping' && selectedPlanId) {
      void loadShoppingList(selectedPlanId);
    }
  }, [activeTab, selectedPlanId, loadShoppingList]);

  const handleAddShoppingItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newItemName.trim();
    if (!selectedPlanId || !name || isMutatingShopping) return;
    setIsMutatingShopping(true);
    try {
      const res = await apiJson<{ success: boolean; message?: string; shoppingList?: ShoppingListItem[] }>(
        '/api/health/meal-plan',
        {
          method: 'POST',
          body: JSON.stringify({
            action: 'add_shopping_item',
            plan_id: selectedPlanId,
            name,
            quantity: newItemQty.trim(),
          }),
        }
      );
      if (res.success) {
        setShoppingList(Array.isArray(res.shoppingList) ? res.shoppingList : []);
        setNewItemName('');
        setNewItemQty('');
      } else {
        toast.error(res.message || 'Không thể thêm mục mua sắm.');
      }
    } catch {
      toast.error('Không thể thêm mục mua sắm.');
    } finally {
      setIsMutatingShopping(false);
    }
  };

  const handleToggleShoppingItem = async (itemId: number) => {
    if (!selectedPlanId || isMutatingShopping) return;
    setIsMutatingShopping(true);
    try {
      const res = await apiJson<{ success: boolean; shoppingList?: ShoppingListItem[] }>('/api/health/meal-plan', {
        method: 'POST',
        body: JSON.stringify({
          action: 'toggle_shopping_item',
          plan_id: selectedPlanId,
          item_id: itemId,
        }),
      });
      if (res.success && Array.isArray(res.shoppingList)) {
        setShoppingList(res.shoppingList);
      }
    } catch {
      toast.error('Không thể cập nhật trạng thái mục mua sắm.');
    } finally {
      setIsMutatingShopping(false);
    }
  };

  const handleRemoveShoppingItem = async (itemId: number) => {
    if (!selectedPlanId || isMutatingShopping) return;
    setIsMutatingShopping(true);
    try {
      const res = await apiJson<{ success: boolean; shoppingList?: ShoppingListItem[] }>('/api/health/meal-plan', {
        method: 'POST',
        body: JSON.stringify({
          action: 'remove_shopping_item',
          plan_id: selectedPlanId,
          item_id: itemId,
        }),
      });
      if (res.success && Array.isArray(res.shoppingList)) {
        setShoppingList(res.shoppingList);
      }
    } catch {
      toast.error('Không thể xóa mục mua sắm.');
    } finally {
      setIsMutatingShopping(false);
    }
  };

  const handleDeletePlan = (id: number) => {
    setConfirmModal({
      isOpen: true,
      title: 'Xóa kế hoạch',
      message: 'Bạn có chắc chắn muốn xóa kế hoạch ăn uống này? Toàn bộ danh sách thực đơn và danh mục mua sắm liên quan sẽ bị xóa vĩnh viễn.',
      type: 'danger',
      onConfirm: async () => {
        try {
          const res = await apiJson<{ success: boolean; message?: string }>(`/api/health/plans/${id}`, { method: 'DELETE' });
          if (res.success) {
            toast.success('Đã xóa kế hoạch thành công');
            await loadPlans();
          } else {
            toast.error(res.message || 'Lỗi khi xóa kế hoạch');
          }
        } catch {
          toast.error('Lỗi khi xóa kế hoạch');
        }
      }
    });
  };

  // Lock scroll when modal is open
  useEffect(() => {
    if (isModalOpen) {
      document.body.style.overflow = 'hidden';
      document.body.style.paddingRight = '8px';
    } else {
      document.body.style.overflow = '';
      document.body.style.paddingRight = '';
    }
    return () => {
      document.body.style.overflow = '';
      document.body.style.paddingRight = '';
    };
  }, [isModalOpen]);

  const openCreatePlanModal = async () => {
    try {
      const me = await apiJson<{ authenticated?: boolean }>('/api/auth/me');
      if (!me.authenticated) {
        setIsAuthOpen(true);
        return;
      }
      setIsModalOpen(true);
    } catch {
      setIsAuthOpen(true);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-slate-900 dark:to-slate-800 transition-colors duration-300">
      <div className="bg-white/60 dark:bg-slate-900/60 backdrop-blur-md shadow-sm border-b border-white/20 dark:border-slate-800/20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
          <Reveal className="text-center" y={20}>
            <h1 className="text-4xl md:text-5xl font-serif italic font-bold text-black dark:text-white mb-4">Quản lý Sức khỏe và Lập kế hoạch</h1>
            <p className="text-xl text-gray-600 dark:text-gray-400 font-serif max-w-2xl mx-auto">
              Lập kế hoạch bữa ăn, theo dõi dinh dưỡng và quản lý sức khỏe một cách thông minh
            </p>
          </Reveal>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 pb-24">
        <HealthFeatures />

        <div className="bg-white/80 dark:bg-slate-800/80 backdrop-blur-md rounded-2xl shadow-md mb-12 border border-white/20 dark:border-slate-700/20 overflow-hidden">
          <HealthTabs activeTab={activeTab} setActiveTab={setActiveTab} />

          <div className="p-6 min-h-[300px]">
            {activeTab === 'plans' && (
              <div className="space-y-6">
                <div className="flex flex-wrap justify-between items-center gap-3 mb-6">
                  <h3 className="text-2xl font-serif font-bold text-black dark:text-white">Kế hoạch bữa ăn</h3>
                  <button onClick={() => void openCreatePlanModal()} className="bg-black dark:bg-white text-white dark:text-black px-5 py-2.5 rounded-full font-semibold hover:bg-gray-800 dark:hover:bg-gray-200 transition-colors inline-flex items-center space-x-2 text-sm cursor-pointer">
                    <Plus className="w-4 h-4" />
                    <span>Tạo kế hoạch mới</span>
                  </button>
                </div>
                <HealthPlanList isLoading={isLoading} plans={plans} onDeletePlan={handleDeletePlan} />
              </div>
            )}
            {activeTab === 'shopping' && (
              <div className="space-y-6">
                {plans.length === 0 ? (
                  <div className="text-center py-12">
                    <ShoppingBag className="w-16 h-16 mx-auto mb-4 text-gray-300 dark:text-slate-600" />
                    <h3 className="text-2xl font-bold mb-2 text-gray-900 dark:text-white">Chưa có kế hoạch bữa ăn</h3>
                    <p className="text-gray-500 dark:text-gray-400 mb-6 max-w-md mx-auto">
                      Hãy tạo một kế hoạch ăn uống trước để quản lý danh sách nguyên liệu cần mua theo từng thực đơn.
                    </p>
                    <button
                      type="button"
                      onClick={() => void openCreatePlanModal()}
                      className="bg-black dark:bg-white text-white dark:text-black px-6 py-2.5 rounded-full font-semibold hover:opacity-90 transition-opacity inline-flex items-center gap-2 text-sm cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      Tạo kế hoạch ngay
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div>
                        <h3 className="text-2xl font-serif font-bold text-black dark:text-white">Danh sách mua sắm</h3>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
                          Đã hoàn thành {shoppingList.filter((i) => i.checked).length}/{shoppingList.length} nguyên liệu
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={selectedPlanId ?? ''}
                          onChange={(e) => setSelectedPlanId(Number(e.target.value))}
                          aria-label="Chọn kế hoạch bữa ăn"
                          className="px-3.5 py-2 rounded-xl border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-amber-400/30"
                        >
                          {plans.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                        {selectedPlanId && (
                          <Link
                            to={`/health/detail/${selectedPlanId}`}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-gray-200 dark:border-slate-600 text-sm font-medium text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors"
                          >
                            Mở kế hoạch
                            <ExternalLink className="w-3.5 h-3.5" />
                          </Link>
                        )}
                      </div>
                    </div>

                    <form onSubmit={handleAddShoppingItem} className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <input
                        type="text"
                        value={newItemName}
                        onChange={(e) => setNewItemName(e.target.value)}
                        placeholder="Thêm nguyên liệu (VD: Ức gà, Bông cải xanh...)"
                        className="sm:col-span-6 px-4 py-2.5 rounded-xl border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-amber-400/30"
                      />
                      <input
                        type="text"
                        value={newItemQty}
                        onChange={(e) => setNewItemQty(e.target.value)}
                        placeholder="Số lượng (VD: 500g, 2 bó)"
                        className="sm:col-span-4 px-4 py-2.5 rounded-xl border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-amber-400/30"
                      />
                      <button
                        type="submit"
                        disabled={isMutatingShopping || !newItemName.trim()}
                        className="sm:col-span-2 bg-black dark:bg-white text-white dark:text-black px-4 py-2.5 rounded-xl font-semibold text-sm hover:opacity-90 transition-opacity disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        Thêm
                      </button>
                    </form>

                    {isLoadingShopping ? (
                      <div className="flex items-center justify-center py-12 text-gray-500 dark:text-gray-400 text-sm gap-2">
                        <Loader2 className="w-5 h-5 animate-spin" />
                        Đang tải danh sách mua sắm...
                      </div>
                    ) : shoppingList.length === 0 ? (
                      <div className="text-center py-10 rounded-2xl border border-dashed border-gray-200 dark:border-slate-700 bg-gray-50/70 dark:bg-slate-900/40">
                        <ShoppingBag className="w-12 h-12 mx-auto mb-3 text-gray-300 dark:text-slate-600" />
                        <p className="font-semibold text-gray-800 dark:text-white mb-1">
                          Kế hoạch này chưa có mục mua sắm nào
                        </p>
                        <p className="text-sm text-gray-500 dark:text-gray-400 max-w-md mx-auto">
                          Nhập nguyên liệu ở thanh phía trên để thêm nhanh vào danh sách đi chợ cho kế hoạch hiện tại.
                        </p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        {[
                          { title: 'Cần mua', items: shoppingList.filter((i) => !i.checked), emptyText: 'Đã mua hết nguyên liệu!' },
                          { title: 'Đã mua', items: shoppingList.filter((i) => i.checked), emptyText: 'Chưa đánh dấu mục nào.' },
                        ].map((group) => (
                          <div
                            key={group.title}
                            className="rounded-2xl border border-gray-100 dark:border-slate-700 bg-white/70 dark:bg-slate-900/50 p-4"
                          >
                            <h4 className="text-sm font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400 mb-3 flex items-center justify-between">
                              <span>{group.title}</span>
                              <span className="px-2 py-0.5 rounded-full bg-gray-100 dark:bg-slate-800 text-xs text-gray-700 dark:text-slate-300">
                                {group.items.length}
                              </span>
                            </h4>
                            {group.items.length === 0 ? (
                              <p className="text-xs text-gray-400 dark:text-slate-500 py-4 text-center">{group.emptyText}</p>
                            ) : (
                              <ul className="space-y-2">
                                {group.items.map((item) => (
                                  <li
                                    key={item.id}
                                    className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700/80"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => void handleToggleShoppingItem(item.id)}
                                      disabled={isMutatingShopping}
                                      className="flex items-center gap-3 text-left flex-1 min-w-0 cursor-pointer"
                                    >
                                      {item.checked ? (
                                        <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
                                      ) : (
                                        <Circle className="w-5 h-5 text-gray-300 dark:text-slate-500 shrink-0" />
                                      )}
                                      <span
                                        className={`text-sm font-medium truncate ${
                                          item.checked
                                            ? 'line-through text-gray-400 dark:text-slate-500'
                                            : 'text-gray-900 dark:text-white'
                                        }`}
                                      >
                                        {item.name}
                                      </span>
                                      {item.quantity && (
                                        <span className="text-xs px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
                                          {item.quantity}
                                        </span>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRemoveShoppingItem(item.id)}
                                      disabled={isMutatingShopping}
                                      className="p-1.5 rounded-lg text-gray-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors cursor-pointer"
                                      aria-label={`Xóa ${item.name}`}
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
            {activeTab === 'nutrition' && (
              <NutritionDashboard />
            )}
          </div>
        </div>

        <Reveal y={24}>
          <div className="bg-white/60 dark:bg-slate-800/60 backdrop-blur-md text-black dark:text-white rounded-2xl shadow-md p-8 md:p-12 text-center border border-white/20 dark:border-slate-700/20">
            <HeartPulse className="w-16 h-16 mx-auto mb-6 text-red-500 animate-pulse" />
            <h2 className="text-3xl font-serif font-bold mb-4">Bắt đầu hành trình sức khỏe của bạn ngay hôm nay</h2>
            <p className="text-gray-600 dark:text-gray-300 mb-8 max-w-xl mx-auto">
              Trải nghiệm sự tiện lợi của việc lập kế hoạch bữa ăn và để chúng tôi giúp bạn đạt được mục tiêu sức khỏe.
            </p>
            <div className="flex flex-col sm:flex-row justify-center items-center gap-4">
              <button onClick={() => void openCreatePlanModal()} className="w-full sm:w-auto bg-black dark:bg-white text-white dark:text-black px-8 py-3 rounded-full hover:bg-gray-800 dark:hover:bg-gray-200 transition-colors font-semibold shadow-lg hover:shadow-xl transform hover:-translate-y-1 duration-300">
                Tạo kế hoạch ngay
              </button>
              <Link to="/about" className="w-full sm:w-auto px-8 py-3 rounded-full bg-white dark:bg-slate-800 text-black dark:text-white border border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-700 transition-all duration-300 font-medium shadow-sm hover:shadow-md inline-flex items-center justify-center">
                Tìm hiểu về chúng tôi <ArrowRight className="w-4 h-4 ml-2" />
              </Link>
            </div>
          </div>
        </Reveal>
      </div>

      <CreatePlanModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={async () => {
          setIsModalOpen(false);
          await loadPlans();
        }}
        defaultDates={defaultDates}
      />
      <AuthModal isOpen={isAuthOpen} onClose={() => setIsAuthOpen(false)} onSuccess={loadPlans} />

      {/* Confirm Deletion Modal */}
      <ConfirmModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        type={confirmModal.type}
        onConfirm={confirmModal.onConfirm}
        onClose={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
}
