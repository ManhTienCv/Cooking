import { useEffect, useState, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, Link, useLocation } from 'react-router-dom';
import { CreditCard, MapPin, Phone, User, FileText, ArrowLeft, CheckCircle, Clock, Truck } from 'lucide-react';
import toast from 'react-hot-toast';

import { useCart } from '../../contexts/CartContext';
import { apiJson } from '../../lib/api';
import { Reveal } from '../../components/motion/ScrollReveal';
import { scrollWindowToTop } from '../../lib/scroll';
import { loadProfilePreferences, type SavedAddress } from '../../lib/profilePreferences';
import { AUTH_CHANGE_EVENT, getAuthChangeDetail } from '../../lib/authEvents';
import { useCheckoutTimer } from '../../hooks/useCheckoutTimer';
import { MapAddressModal, type SelectedMapAddress } from '../../components/common/MapAddressModal';

function formatPrice(n: number) {
  return n.toLocaleString('vi-VN') + 'đ';
}

export default function Checkout() {
  const { items: allCartItems, refresh } = useCart();
  const navigate = useNavigate();
  const location = useLocation();

  // Bộ đếm 20 phút giữ chỗ đơn hàng (tự reset khi về giỏ hàng, giữ nguyên khi chuyển bước)
  const {
    formatted: timerFormatted,
    percentage: timerPercentage,
    isUrgent: timerIsUrgent,
    isExpired: timerIsExpired,
  } = useCheckoutTimer(() => {
    toast.error('⏰ Đã hết thời gian giữ đơn hàng (20 phút). Đang đưa về giỏ hàng...');
    setTimeout(() => {
      navigate('/cart', { replace: true });
    }, 2000);
  });

  const state = location.state as { cartItemIds?: number[] } | null;
  const cartItemIds = useMemo(() => state?.cartItemIds || [], [state]);

  const items = useMemo(() => {
    if (cartItemIds.length > 0) {
      return allCartItems.filter((item) => cartItemIds.includes(item.id));
    }
    return allCartItems;
  }, [allCartItems, cartItemIds]);

  const total = useMemo(() => {
    return items.reduce((sum, item) => {
      const price = item.product_sale_price ?? item.product_price;
      return sum + price * item.quantity;
    }, 0);
  }, [items]);

  const [submitting, setSubmitting] = useState(false);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState('');

  // GHN & Map states
  const [shippingFee, setShippingFee] = useState<number | null>(null);
  const [toDistrictId, setToDistrictId] = useState<number | null>(null);
  const [toWardCode, setToWardCode] = useState<string | null>(null);
  const [mapModalOpen, setMapModalOpen] = useState(false);
  const [integrations, setIntegrations] = useState<{
    momo: { configured: boolean; sandbox: boolean };
    ghn: { configured: boolean; sandbox: boolean };
  } | null>(null);
  // Đồng bộ quy tắc phí vận chuyển phía server: đơn >= 500.000đ miễn phí, còn lại dùng cước GHN hoặc phí chuẩn 29.000đ
  const effectiveShippingFee = total >= 500000 ? 0 : (shippingFee ?? 29000);
  const grandTotal = total + effectiveShippingFee;
  const MOMO_MAX_LIMIT = 50_000_000;
  const exceedsMoMoLimit = grandTotal > MOMO_MAX_LIMIT;

  const [form, setForm] = useState({
    shipping_name: '',
    shipping_phone: '',
    shipping_address: '',
    payment_method: 'momo',
    note: '',
  });

  const isCheckoutPhoneInvalid = form.shipping_phone.trim() !== '' && !/^[0-9]{10}$/.test(form.shipping_phone.trim());

  useEffect(() => {
    if (exceedsMoMoLimit && form.payment_method === 'momo') {
      setForm((f) => ({ ...f, payment_method: 'bank_transfer' }));
    }
  }, [exceedsMoMoLimit, form.payment_method]);

  const set = useCallback((key: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value })), []);

  const loadMe = useCallback(async () => {
    try {
      const me = await apiJson<{ authenticated: boolean; user?: { email: string; full_name?: string } }>('/api/auth/me');
      const prefs = loadProfilePreferences(me.user?.email);

      setSavedAddresses(prefs.addresses);

      const defaultAddress = prefs.addresses.find((item) => item.isDefault) ?? prefs.addresses[0];
      if (defaultAddress) {
        setSelectedAddressId(defaultAddress.id);
        setForm((f) => ({
          ...f,
          shipping_name: defaultAddress.name,
          shipping_phone: defaultAddress.phone,
          shipping_address: defaultAddress.address,
        }));
      } else if (me.user?.full_name) {
        setForm((f) => ({ ...f, shipping_name: f.shipping_name || me.user?.full_name || '' }));
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadMe();

    apiJson<{
      success: boolean;
      momo: { configured: boolean; sandbox: boolean };
      ghn: { configured: boolean; sandbox: boolean };
    }>('/api/marketplace/integrations/status')
      .then((res) => {
        if (res?.momo && res?.ghn) {
          setIntegrations({ momo: res.momo, ghn: res.ghn });
        }
      })
      .catch(() => {
        // Non-blocking
      });

    const onAuthChange = (event: Event) => {
      const detail = getAuthChangeDetail(event);
      if (detail.authenticated === false) {
        setSavedAddresses([]);
        setSelectedAddressId('');
        return;
      }
      void loadMe();
    };
    window.addEventListener(AUTH_CHANGE_EVENT, onAuthChange);
    return () => window.removeEventListener(AUTH_CHANGE_EVENT, onAuthChange);
  }, [loadMe]);

  const calculateGhnShippingFee = useCallback(async (districtId: number, wardCode: string) => {
    try {
      const feeRes = await apiJson<{ success: boolean; data: { total: number; source?: string } }>('/api/marketplace/shipping/ghn/fee', {
        method: 'POST',
        body: JSON.stringify({
          to_district_id: districtId,
          to_ward_code: wardCode,
          weight: Math.max(500, items.reduce((sum, it) => sum + it.quantity * 500, 0)),
          insurance_value: total,
          order_subtotal: total,
          delivery_type: 'standard',
        }),
      });
      if (typeof feeRes.data?.total === 'number') {
        setShippingFee(feeRes.data.total);
        if (feeRes.data.total === 0) {
          toast.success('Đơn hàng đủ điều kiện miễn phí vận chuyển!');
        } else if (feeRes.data.source === 'ghn') {
          toast.success(`Cập nhật cước vận chuyển GHN: ${feeRes.data.total.toLocaleString('vi-VN')}đ`);
        }
      }
    } catch {
      setShippingFee(total >= 500000 ? 0 : 29000);
    }
  }, [items, total]);

  const selectAddress = useCallback((address: SavedAddress) => {
    setSelectedAddressId(address.id);
    setForm((f) => ({
      ...f,
      shipping_name: address.name,
      shipping_phone: address.phone,
      shipping_address: address.address,
    }));
    // Reset tọa độ GHN cũ khi chuyển sang địa chỉ đã lưu
    setToDistrictId(null);
    setToWardCode(null);
    setShippingFee(null);
  }, []);

  const handleMapSelectAddress = useCallback(async (data: SelectedMapAddress) => {
    setForm((f) => ({ ...f, shipping_address: data.fullAddress }));
    setSelectedAddressId('');

    if (data.ghnDistrictId) {
      setToDistrictId(data.ghnDistrictId);
      const wardCode = data.ghnWardCode || '20101';
      setToWardCode(wardCode);
      void calculateGhnShippingFee(data.ghnDistrictId, wardCode);
    } else {
      setShippingFee(29000);
    }
  }, [calculateGhnShippingFee]);

  const onSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (items.length === 0) {
      toast.error('Giỏ hàng trống');
      return;
    }
    if (!form.shipping_name.trim() || !form.shipping_phone.trim() || !form.shipping_address.trim()) {
      toast.error('Vui lòng nhập đầy đủ thông tin giao hàng');
      return;
    }
    const phoneVal = form.shipping_phone.trim();
    if (!/^[0-9]{10}$/.test(phoneVal)) {
      toast.error('Số điện thoại phải bao gồm đúng 10 chữ số và không chứa ký tự khác.');
      return;
    }
    if (form.payment_method === 'momo' && exceedsMoMoLimit) {
      toast.error('Đơn hàng vượt hạn mức thanh toán MoMo (tối đa 50.000.000đ). Vui lòng chọn VietQR hoặc COD.');
      return;
    }

    const refRecipeId = Number(sessionStorage.getItem('cook_ref_recipe_id')) || undefined;

    setSubmitting(true);
    try {
      const result = await apiJson<{ success: boolean; order_id: number; total_amount: number }>(
        '/api/marketplace/orders',
        {
          method: 'POST',
          body: JSON.stringify({
            ...form,
            to_district_id: toDistrictId,
            to_ward_code: toWardCode,
            delivery_type: 'standard',
            ref_recipe_id: refRecipeId,
            cart_item_ids: cartItemIds.length > 0 ? cartItemIds : undefined,
          }),
        }
      );

      // Nếu thanh toán bằng MoMo Sandbox
      if (form.payment_method === 'momo') {
        try {
          const momoRes = await apiJson<{ success: boolean; payUrl?: string; message?: string }>(
            `/api/marketplace/orders/${result.order_id}/momo`,
            { method: 'POST' }
          );
          if (momoRes.payUrl) {
            await refresh();
            toast.success('Đang chuyển sang cổng thanh toán MoMo...');
            window.location.href = momoRes.payUrl;
            return;
          }
        } catch (momoErr) {
          toast.error(momoErr instanceof Error ? momoErr.message : 'Lỗi khởi tạo thanh toán MoMo');
          navigate('/orders/' + result.order_id, { replace: true });
          return;
        }
      }


      await refresh();
      sessionStorage.removeItem('cook_ref_recipe_id');
      toast.success('Đặt hàng thành công!');
      navigate('/orders/' + result.order_id, { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lỗi đặt hàng');
    } finally {
      setSubmitting(false);
    }
  };

  if (items.length === 0) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] dark:bg-slate-900 flex items-center justify-center font-vietnam">
        <div className="text-center">
          <div className="text-6xl mb-4">🛒</div>
          <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">Giỏ hàng trống</h2>
          <Link to="/shop" onClick={scrollWindowToTop} className="text-slate-900 dark:text-white hover:underline font-bold">← Về cửa hàng</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FAF7F2] dark:bg-slate-900 transition-colors font-vietnam">
      <div className="bg-white/60 dark:bg-slate-900/60 backdrop-blur-md border-b border-white/20 dark:border-slate-800/20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <Reveal y={16}>
            <div className="flex items-center gap-3 mb-2">
              <div className="p-2.5 bg-green-100 dark:bg-green-900/30 rounded-xl">
                <CreditCard className="w-6 h-6 text-green-600 dark:text-green-400" />
              </div>
              <h1 className="text-3xl font-serif italic font-bold text-black dark:text-white">Thanh toán</h1>
            </div>
          </Reveal>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* 20-Minute Order Holding Countdown */}
        <Reveal y={12}>
          <div
            className={`mb-8 rounded-2xl border p-4 sm:p-5 transition-all flex flex-col sm:flex-row items-center justify-between gap-4 shadow-sm ${timerIsUrgent
              ? 'border-red-300 bg-red-50/90 dark:border-red-900/60 dark:bg-red-950/30 text-red-900 dark:text-red-200'
              : 'border-amber-200/90 bg-amber-50/80 dark:border-amber-900/40 dark:bg-amber-950/20 text-amber-950 dark:text-amber-200'
              }`}
          >
            <div className="flex items-center gap-3.5 w-full sm:w-auto">
              <div
                className={`p-2.5 rounded-xl shrink-0 ${timerIsUrgent
                  ? 'bg-red-200 dark:bg-red-900/60 text-red-700 dark:text-red-300 animate-pulse'
                  : 'bg-amber-200/80 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300'
                  }`}
              >
                <Clock className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider">Thời gian giữ đơn hàng:</span>
                  <span className="font-mono text-base sm:text-lg font-extrabold tracking-tight">{timerFormatted}</span>
                </div>
                <p className="text-xs opacity-80 mt-0.5">
                  {timerIsUrgent
                    ? '⚠️ Sắp hết 20 phút giữ chỗ các sản phẩm trong giỏ. Vui lòng hoàn tất đặt hàng!'
                    : 'Giỏ hàng & đơn thanh toán được bảo lưu tự động trong 20 phút.'}
                </p>
              </div>
            </div>
            <div className="w-full sm:w-44 space-y-1">
              <div className="w-full h-2.5 bg-gray-200/80 dark:bg-slate-700 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-1000 rounded-full ${timerIsUrgent ? 'bg-red-500' : 'bg-amber-500'
                    }`}
                  style={{ width: `${timerPercentage}%` }}
                />
              </div>
            </div>
          </div>
        </Reveal>

        {/* Timeout modal if 20 mins expire */}
        {timerIsExpired && createPortal(
          <div className="fixed inset-0 z-[99999] bg-black/75 backdrop-blur-md flex items-center justify-center p-4">
            <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 max-w-md w-full text-center space-y-4 border border-red-200 dark:border-red-900/50 shadow-2xl">
              <div className="w-16 h-16 rounded-2xl bg-red-100 dark:bg-red-900/40 text-red-600 dark:text-red-400 mx-auto flex items-center justify-center text-3xl">
                ⏰
              </div>
              <h3 className="text-xl font-bold text-gray-950 dark:text-white">Hết thời gian giữ đơn hàng!</h3>
              <p className="text-sm text-gray-600 dark:text-slate-300">
                Đã hết hạn 20 phút giữ chỗ các sản phẩm. Hệ thống sẽ chuyển bạn về giỏ hàng để cập nhật trạng thái mới nhất.
              </p>
              <Link
                to="/cart"
                onClick={scrollWindowToTop}
                className="inline-block w-full py-3.5 bg-black dark:bg-white text-white dark:text-black rounded-xl font-bold text-sm hover:opacity-85 transition"
              >
                Quay lại Giỏ hàng
              </Link>
            </div>
          </div>,
          document.body
        )}

        <form onSubmit={onSubmitOrder} className="grid lg:grid-cols-5 gap-8">
          {/* Form */}
          <div className="lg:col-span-3 space-y-6">
            <Reveal y={12}>
              <div className="bg-white dark:bg-slate-800/80 rounded-2xl border border-gray-100 dark:border-slate-700/50 p-6">
                <h3 className="font-bold text-lg text-gray-900 dark:text-white mb-5 flex items-center gap-2">
                  <MapPin className="w-5 h-5 text-amber-500" /> Thông tin giao hàng
                </h3>

                <div className="space-y-4">
                  {savedAddresses.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-semibold uppercase tracking-wide text-gray-400 dark:text-slate-500">Địa chỉ đã lưu</p>
                        <Link to="/account" className="text-xs font-bold text-slate-900 dark:text-white hover:underline">+ Sổ địa chỉ</Link>
                      </div>
                      {savedAddresses.map((address) => (
                        <button
                          key={address.id}
                          type="button"
                          onClick={() => selectAddress(address)}
                          className={`w-full rounded-xl border p-4 text-left transition-all ${selectedAddressId === address.id
                            ? 'border-slate-900 bg-stone-50/80 dark:border-white dark:bg-slate-700/50 shadow-sm'
                            : 'border-gray-200 hover:border-gray-300 dark:border-slate-700'
                            }`}
                        >
                          <span className="block text-sm font-bold text-gray-900 dark:text-white">
                            {address.name} <span className="font-normal text-gray-400">| {address.phone}</span>
                          </span>
                          <span className="mt-1 block text-sm text-gray-500 dark:text-slate-400">{address.address}</span>
                          {address.isDefault && <span className="mt-2 inline-flex rounded border border-red-300 px-2 py-0.5 text-xs font-semibold text-red-500">Mặc định</span>}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Name */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                      <User className="w-3.5 h-3.5 inline mr-1" /> Họ tên người nhận *
                    </label>
                    <input
                      type="text"
                      required
                      value={form.shipping_name}
                      onChange={set('shipping_name')}
                      placeholder="Nguyễn Văn A"
                      className="w-full px-4 py-3 border border-gray-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20 bg-white dark:bg-slate-800 text-black dark:text-white transition-all"
                    />
                  </div>

                  {/* Phone */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                      <Phone className="w-3.5 h-3.5 inline mr-1" /> Số điện thoại *
                    </label>
                    <input
                      type="tel"
                      required
                      value={form.shipping_phone}
                      onChange={(e) => setForm((f) => ({ ...f, shipping_phone: e.target.value }))}
                      placeholder="0912345678"
                      className={`w-full px-4 py-3 border rounded-xl focus:outline-none transition-all ${isCheckoutPhoneInvalid
                        ? 'border-red-500 dark:border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20 bg-white dark:bg-slate-800 text-black dark:text-white'
                        : 'border-gray-200 dark:border-slate-700 focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20 bg-white dark:bg-slate-800 text-black dark:text-white'
                        }`}
                    />
                    {isCheckoutPhoneInvalid && (
                      <p className="mt-1 text-xs text-red-500 font-semibold">
                        Số điện thoại phải có đúng 10 số và không chứa ký tự.
                      </p>
                    )}
                  </div>

                  {/* Address */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                        <MapPin className="w-3.5 h-3.5 inline mr-1" /> Địa chỉ giao hàng *
                      </label>
                      <button
                        type="button"
                        onClick={() => setMapModalOpen(true)}
                        className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 transition"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        Chọn từ Bản đồ (Maps & GPS)
                      </button>
                    </div>
                    <textarea
                      required
                      value={form.shipping_address}
                      onChange={set('shipping_address')}
                      placeholder="Số nhà, đường, phường/xã, quận/huyện, tỉnh/thành phố"
                      rows={3}
                      className="w-full px-4 py-3 border border-gray-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20 bg-white dark:bg-slate-800 text-black dark:text-white transition-all resize-none"
                    />
                  </div>

                  {/* Phương thức vận chuyển */}
                  <div>
                    <label className="block text-sm font-bold text-gray-900 dark:text-white mb-2">
                      Phương thức vận chuyển
                    </label>
                    <div className="p-4 rounded-xl border border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30 dark:border-emerald-500 shadow-sm">
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Truck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          <span className="text-sm font-bold text-gray-900 dark:text-white">Tiêu chuẩn (GHN Express)</span>
                          {integrations?.ghn.sandbox && (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-200 dark:border-amber-700/60">
                              Sandbox / Demo
                            </span>
                          )}
                        </div>
                        <span className="text-xs font-black text-emerald-600 dark:text-emerald-400">
                          {effectiveShippingFee > 0 ? formatPrice(effectiveShippingFee) : 'Miễn phí'}
                        </span>
                      </div>
                      <p className="text-xs text-gray-500 dark:text-slate-400">
                        Giao toàn quốc 2 - 3 ngày bởi GHN Express
                        {integrations && !integrations.ghn.configured
                          ? ' · Áp dụng biểu phí vận chuyển nội bộ tiêu chuẩn'
                          : ''}
                      </p>
                    </div>
                  </div>

                  {/* Note */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                      <FileText className="w-3.5 h-3.5 inline mr-1" /> Ghi chú
                    </label>
                    <textarea
                      value={form.note}
                      onChange={set('note')}
                      placeholder="Ghi chú cho người bán (tùy chọn)"
                      rows={2}
                      className="w-full px-4 py-3 border border-gray-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20 bg-white dark:bg-slate-800 text-black dark:text-white transition-all resize-none"
                    />
                  </div>
                </div>
              </div>
            </Reveal>

            <Reveal y={12} delay={0.06}>
              <div className="bg-white dark:bg-slate-800/80 rounded-2xl border border-gray-100 dark:border-slate-700/50 p-6">
                <h3 className="font-bold text-lg text-gray-900 dark:text-white mb-4 flex items-center gap-2">
                  <CreditCard className="w-5 h-5 text-amber-500" /> Phương thức thanh toán
                </h3>
                <div className="space-y-3">
                  {[
                    {
                      value: 'momo',
                      label: 'Ví MoMo / ATM / Thẻ quốc tế',
                      desc: exceedsMoMoLimit
                        ? 'Không khả dụng cho đơn vượt 50.000.000đ. Vui lòng chọn Chuyển khoản VietQR hoặc COD.'
                        : integrations && !integrations.momo.configured
                        ? 'Cổng MoMo chưa cấu hình đầy đủ biến môi trường trên máy chủ. Bạn có thể chọn VietQR hoặc COD.'
                        : integrations?.momo.sandbox
                        ? 'Chế độ MoMo Sandbox / Demo — dùng thẻ test MoMo, không trừ tiền thật.'
                        : 'Chuyển tiếp đến cổng thanh toán MoMo an toàn sau khi xác nhận đặt hàng',
                      emoji: '📱',
                      badge: exceedsMoMoLimit
                        ? 'Vượt hạn mức 50tr'
                        : integrations && !integrations.momo.configured
                        ? 'Chưa cấu hình'
                        : integrations?.momo.sandbox
                        ? 'Sandbox / Demo'
                        : 'MoMo Gateway',
                      disabled: exceedsMoMoLimit,
                    },
                    {
                      value: 'bank_transfer',
                      label: 'Chuyển khoản ngân hàng (VietQR 24/7)',
                      desc: 'Chuyển tiếp đến trang nhận mã QR và cú pháp thanh toán tức thì sau khi tạo đơn',
                      emoji: '🏦',
                      badge: 'VietQR 24/7',
                      disabled: false,
                    },
                    {
                      value: 'cod',
                      label: 'Thanh toán khi nhận hàng (COD)',
                      desc: 'Thanh toán bằng tiền mặt trực tiếp cho nhân viên giao hàng khi nhận kiện hàng',
                      emoji: '💵',
                      badge: 'Tiền mặt',
                      disabled: false,
                    },
                  ].map((pm) => (
                    <label
                      key={pm.value}
                      className={`flex items-start justify-between p-4 rounded-xl border transition-all ${
                        pm.disabled
                          ? 'opacity-55 cursor-not-allowed border-gray-200 bg-gray-50 dark:border-slate-700 dark:bg-slate-900/40'
                          : form.payment_method === pm.value
                          ? 'cursor-pointer border-amber-400 bg-amber-50/70 dark:bg-amber-900/10 dark:border-amber-500 shadow-sm ring-1 ring-amber-400/30'
                          : 'cursor-pointer border-gray-200 dark:border-slate-700 hover:border-gray-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-start gap-3.5">
                        <input
                          type="radio"
                          name="payment"
                          value={pm.value}
                          disabled={pm.disabled}
                          checked={form.payment_method === pm.value}
                          onChange={set('payment_method')}
                          className="accent-amber-500 mt-1"
                        />
                        <span className="text-2xl shrink-0 select-none">{pm.emoji}</span>
                        <div>
                          <p className="text-sm font-bold text-gray-900 dark:text-white">{pm.label}</p>
                          <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 leading-relaxed">{pm.desc}</p>
                        </div>
                      </div>
                      {pm.badge && (
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-stone-100 text-stone-700 dark:bg-slate-700 dark:text-slate-300 shrink-0 ml-2">
                          {pm.badge}
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              </div>
            </Reveal>
          </div>

          {/* Order Summary */}
          <div className="lg:col-span-2">
            <div className="sticky top-24 bg-white dark:bg-slate-800/80 rounded-2xl border border-gray-100 dark:border-slate-700/50 p-6 shadow-sm">
              <h3 className="font-bold text-lg text-gray-900 dark:text-white mb-4">Đơn hàng ({items.length} sp)</h3>

              <div className="space-y-3 max-h-[300px] overflow-y-auto mb-4 pr-1">
                {items.map((item) => {
                  const price = item.product_sale_price ?? item.product_price;
                  return (
                    <div key={item.id} className="flex gap-3">
                      <div className="w-12 h-12 shrink-0 rounded-lg overflow-hidden bg-gray-100 dark:bg-slate-700">
                        {item.product_image ? (
                          <img src={item.product_image} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-sm text-gray-300">📦</div>
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-gray-900 dark:text-white font-medium line-clamp-1">{item.product_name}</p>
                        {item.variant_name && (
                          <p className="text-[10px] text-amber-600 dark:text-amber-400 font-medium truncate">{item.variant_name}</p>
                        )}
                        <p className="text-xs text-gray-400">x{item.quantity}</p>
                      </div>
                      <span className="text-xs font-bold text-gray-900 dark:text-white whitespace-nowrap">{formatPrice(price * item.quantity)}</span>
                    </div>
                  );
                })}
              </div>

              <div className="border-t border-gray-100 dark:border-slate-700 pt-4 space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">Tạm tính</span>
                  <span className="font-medium text-gray-900 dark:text-white">{formatPrice(total)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">
                    Phí vận chuyển (GHN Express)
                  </span>
                  <span className={effectiveShippingFee > 0 ? "font-medium text-gray-900 dark:text-white" : "text-emerald-600 dark:text-emerald-400 font-bold"}>
                    {effectiveShippingFee > 0 ? formatPrice(effectiveShippingFee) : 'Miễn phí'}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">Dự kiến nhận hàng</span>
                  <span className="text-gray-900 dark:text-gray-300 font-medium">
                    2 - 3 ngày (GHN Express)
                  </span>
                </div>
                <div className="border-t border-gray-100 dark:border-slate-700 pt-3 flex justify-between">
                  <span className="font-bold text-gray-900 dark:text-white">Tổng thanh toán</span>
                  <span className="text-xl font-extrabold text-red-600 dark:text-red-400">{formatPrice(total + effectiveShippingFee)}</span>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="mt-5 w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 bg-black dark:bg-white text-white dark:text-black rounded-full font-bold text-base hover:bg-gray-800 dark:hover:bg-gray-100 disabled:opacity-50 transition-all shadow-lg"
              >
                <CheckCircle className="w-5 h-5" />
                {submitting
                  ? 'Đang xử lý đơn hàng...'
                  : form.payment_method === 'momo'
                  ? 'Tiếp tục thanh toán MoMo'
                  : form.payment_method === 'bank_transfer'
                  ? 'Đặt hàng & Nhận mã VietQR'
                  : 'Xác nhận đặt hàng (COD)'}
              </button>

              <Link to="/cart" onClick={scrollWindowToTop} className="block text-center mt-3 text-sm text-gray-500 hover:text-amber-600 transition-colors">
                <ArrowLeft className="w-3.5 h-3.5 inline mr-1" /> Quay lại giỏ hàng
              </Link>
            </div>
          </div>
        </form>
      </div>

      <MapAddressModal
        open={mapModalOpen}
        onClose={() => setMapModalOpen(false)}
        initialAddress={form.shipping_address}
        onSelectAddress={handleMapSelectAddress}
      />
    </div>
  );
}
