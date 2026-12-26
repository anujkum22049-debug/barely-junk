import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CreditCard,
  Info,
  Loader2,
  LocateFixed,
  Lock,
  MapPin,
  Pencil,
  Plus,
  Receipt,
  RefreshCw,
  Smartphone,
  Trash2,
  Truck,
  WifiOff,
} from 'lucide-react';
import { AddressForm } from '../components/AddressForm';
import { ProductImage } from '../components/ProductImage';
import { useStore } from '../context/StoreContext';
import { ApiError } from '../services/apiClient';
import { getAnalyticsVisitorId, trackStoreEvent } from '../services/analyticsClient';
import {
  createIdempotencyKey,
  createPaymentOrder,
  getPaymentStatus,
  isVerifiedCapturedOnlinePayment,
  openCashfreeCheckout,
  verifyPayment,
} from '../services/paymentService';
import { Address, PaymentMethod } from '../types';
import { formatAddressStreet, formatFullAddress, isValidAddress } from '../utils/address';
import { getPackPricing, resolveProductById } from '../utils/catalog';
import { checkPincodeServiceability } from '../utils/commerceRules';
import { detectBrowserLiveLocation } from '../utils/geolocation';

type CheckoutStep = 'address' | 'summary' | 'payment';

interface PaymentFeedbackState {
  kind: 'failed' | 'cancelled' | 'pending';
  message: string;
  pendingPaymentId?: string;
}

const PAYMENT_OPTIONS: {
  id: PaymentMethod;
  label: string;
  subtitle: string;
  badge: React.ReactNode;
}[] = [
  {
    id: 'Online Payment',
    label: 'Online Payment (Cashfree)',
    subtitle: 'UPI, Debit & Credit Cards, Net Banking · Prepaid orders only',
    badge: (
      <span className="inline-flex items-center gap-1.5 text-[10px] font-bold">
        <Smartphone className="w-4 h-4 text-[#3a6b35] dark:text-[#6DD184]" />
        <span className="px-1.5 py-0.5 rounded bg-[#eef4eb] text-[#1D3F1E] dark:bg-[#223A2C] dark:text-[#8FE09F]">UPI</span>
        <span className="px-1.5 py-0.5 rounded bg-blue-900 text-white dark:bg-blue-800">CARDS</span>
        <CreditCard className="w-4 h-4 text-neutral-600 dark:text-[#B8C0C8] hidden sm:inline" />
      </span>
    ),
  },
];

export const CheckoutPage: React.FC = () => {
  const {
    products,
    storeSettings,
    cashfreeConfigured,
    isOnline,
    cart,
    itemCount,
    subtotal,
    tax,
    deliveryFee,
    handlingFee,
    total,
    authLoading,
    isAuthenticated,
    user,
    addresses,
    selectedAddressId,
    setSelectedAddressId,
    addAddress,
    updateAddress,
    deleteAddress,
    refreshOrders,
    recordOrderSuccess,
    startLoginFromCart,
    navigate,
    showToast,
  } = useStore();

  const [step, setStep] = useState<CheckoutStep>('address');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Online Payment');
  const [formMode, setFormMode] = useState<'none' | 'add' | 'edit'>('none');
  const [editingAddress, setEditingAddress] = useState<Address | null>(null);
  const [gpsPrefill, setGpsPrefill] = useState<Partial<Address> | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [detectingTopGps, setDetectingTopGps] = useState(false);
  const [topGpsError, setTopGpsError] = useState('');

  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);
  const [submittingLabel, setSubmittingLabel] = useState('Processing...');
  const [paymentFeedback, setPaymentFeedback] = useState<PaymentFeedbackState | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createIdempotencyKey());

  const submitLockRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const returnVerifyHandledRef = useRef<string | null>(null);

  const selectedAddress = useMemo(
    () => addresses.find((a) => a.id === selectedAddressId),
    [addresses, selectedAddressId]
  );
  const hasValidSelectedAddress = isValidAddress(selectedAddress);

  const isAdminUser = isAuthenticated && user.role === 'admin';

  useEffect(() => {
    if (cart.length > 0 && !authLoading && !isAdminUser) {
      void trackStoreEvent('checkout_started', { path: '/checkout' });
    }
  }, [authLoading, cart.length, isAdminUser]);

  const checkoutRequestSignature = useMemo(() => {
    const cartSig = cart
      .map((item) => `${item.productId}:${item.packSize}:${item.quantity}`)
      .sort()
      .join('|');
    const addrSig = selectedAddress
      ? [
          selectedAddress.id,
          selectedAddress.fullName,
          selectedAddress.phone,
          selectedAddress.houseBuilding,
          selectedAddress.streetArea,
          selectedAddress.city,
          selectedAddress.state,
          selectedAddress.pincode,
        ].join('~')
      : 'none';
    return `${cartSig}::${addrSig}::${paymentMethod}::${total}`;
  }, [cart, selectedAddress, paymentMethod, total]);

  const lastSignatureRef = useRef<string>(checkoutRequestSignature);

  useEffect(() => {
    if (lastSignatureRef.current !== checkoutRequestSignature) {
      lastSignatureRef.current = checkoutRequestSignature;
      // Rotate idempotency key only when cart contents or checkout details change;
      // keep the same key across retries of the identical checkout request.
      setIdempotencyKey(createIdempotencyKey());
      setPaymentFeedback(null);
    }
  }, [checkoutRequestSignature]);

  const enabledPaymentOptions = PAYMENT_OPTIONS;

  useEffect(() => {
    if (!enabledPaymentOptions.some((opt) => opt.id === paymentMethod)) {
      setPaymentMethod(enabledPaymentOptions[0].id);
    }
  }, [enabledPaymentOptions, paymentMethod]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Verify returned Cashfree redirect checkout (?cf_order_id=...) automatically on mount/auth
  useEffect(() => {
    if (!isAuthenticated || !isOnline || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const cfOrderId = params.get('cf_order_id')?.trim();
    if (!cfOrderId || returnVerifyHandledRef.current === cfOrderId) return;
    returnVerifyHandledRef.current = cfOrderId;

    params.delete('cf_order_id');
    const remaining = params.toString();
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${remaining ? `?${remaining}` : ''}`
    );

    setStep('payment');
    submitLockRef.current = true;
    setIsSubmittingPayment(true);
    setSubmittingLabel('Verifying Cashfree Payment...');

    void verifyPayment({ cashfreeOrderId: cfOrderId })
      .then((verification) => {
        if (
          isVerifiedCapturedOnlinePayment({
            verified: verification.verified,
            captured: verification.captured,
            gatewayStatus: verification.gatewayStatus,
            paymentStatus: verification.paymentStatus,
            payment: verification.payment,
          })
        ) {
          recordOrderSuccess({
            ...verification.order,
            payment: verification.payment,
            paymentStatus: verification.paymentStatus,
          });
          void refreshOrders();
          navigate('order-success');
          return;
        }
        if (
          verification.paymentStatus === 'Pending' ||
          verification.gatewayStatus === 'PENDING' ||
          verification.gatewayStatus === 'ACTIVE'
        ) {
          setPaymentFeedback({
            kind: 'pending',
            message:
              verification.message ||
              'Payment is awaiting final confirmation from Cashfree. Check status below before retrying.',
            pendingPaymentId: verification.payment?.paymentId,
          });
          return;
        }
        setIdempotencyKey(createIdempotencyKey());
        setPaymentFeedback({
          kind: 'failed',
          message:
            verification.message ||
            'Payment could not be completed. Your cart and delivery address remain saved.',
        });
      })
      .catch((err) => {
        setPaymentFeedback({
          kind: 'pending',
          message:
            err instanceof Error
              ? err.message
              : 'Unable to verify returned payment immediately. Please retry or check status.',
        });
      })
      .finally(() => {
        submitLockRef.current = false;
        setIsSubmittingPayment(false);
      });
  }, [isAuthenticated, isOnline, navigate, recordOrderSuccess, refreshOrders]);

  const pincodeStatus = useMemo(() => {
    if (!selectedAddress || !hasValidSelectedAddress) {
      return { serviceable: true as const };
    }
    return checkPincodeServiceability(selectedAddress.pincode, {
      mode: storeSettings.serviceabilityMode,
      pincodesText: storeSettings.serviceablePincodesText,
    });
  }, [
    hasValidSelectedAddress,
    selectedAddress,
    storeSettings.serviceabilityMode,
    storeSettings.serviceablePincodesText,
  ]);

  const isBelowMinOrder =
    storeSettings.minOrderValueRupees > 0 &&
    subtotal < storeSettings.minOrderValueRupees;
  const onlineCheckoutReady =
    storeSettings.enableOnlinePayment && cashfreeConfigured;
  const checkoutBlockedByStore =
    !isOnline ||
    !storeSettings.isStoreOpen ||
    isBelowMinOrder ||
    !onlineCheckoutReady ||
    !pincodeStatus.serviceable;

  if (cart.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-16 text-center">
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-10 transition-colors">
          <h1 className="font-display text-2xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
            Your cart is empty
          </h1>
          <p className="mt-2 text-sm text-neutral-600 dark:text-[#B8C0C8]">
            Add some snacks before heading to checkout.
          </p>
          <button
            type="button"
            onClick={() => navigate('shop', { category: 'All', search: '' })}
            className="mt-6 px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            Go to Shop
          </button>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-7 sm:p-9 text-center space-y-4 transition-colors">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#e8f0e6] text-[#3a6b35] dark:bg-[#223A2C] dark:text-[#8FE09F] flex items-center justify-center">
            <Lock className="w-7 h-7" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
            Sign in to continue checkout
          </h1>
          <p className="text-sm text-neutral-600 dark:text-[#B8C0C8]">
            Please log in or create your Barely Junk account to add your delivery address and place your order.
          </p>
          <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              type="button"
              onClick={startLoginFromCart}
              className="w-full sm:w-auto px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Login / Sign Up
            </button>
            <button
              type="button"
              onClick={() => navigate('cart')}
              className="w-full sm:w-auto px-6 py-3 rounded-xl border border-[#EAE5D9] dark:border-[#454C56] text-[#1D3F1E] dark:text-[#F4F6F4] hover:bg-[#F6F3EA] dark:hover:bg-[#343A42] text-sm font-semibold transition-colors cursor-pointer"
            >
              Back to Cart
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isNewCustomer = addresses.length === 0;
  const showAddressForm = isNewCustomer || formMode !== 'none';

  const openManualAddForm = () => {
    setTopGpsError('');
    setEditingAddress(null);
    setGpsPrefill(null);
    setFormMode('add');
    setFormKey((k) => k + 1);
  };

  const openEditForm = (addr: Address) => {
    setTopGpsError('');
    setEditingAddress(addr);
    setGpsPrefill(null);
    setFormMode('edit');
    setFormKey((k) => k + 1);
  };

  const handleDetectLocationForNewAddress = async () => {
    setTopGpsError('');
    setDetectingTopGps(true);
    try {
      const detected = await detectBrowserLiveLocation();
      setEditingAddress(null);
      setGpsPrefill({
        fullName: user.name,
        phone: user.phone,
        houseBuilding: detected.houseBuilding,
        streetArea: detected.streetArea,
        city: detected.city,
        state: detected.state,
        pincode: detected.pincode,
        label: 'Home',
      });
      setFormMode('add');
      setFormKey((k) => k + 1);
      showToast('Location detected! Confirm address details to continue.');
    } catch (err) {
      setTopGpsError(
        err instanceof Error
          ? err.message
          : 'Unable to fetch your current location.'
      );
    } finally {
      setDetectingTopGps(false);
    }
  };

  const handleSaveAddressFromForm = async (values: Omit<Address, 'id'>) => {
    try {
      if (formMode === 'edit' && editingAddress) {
        const updated = await updateAddress({
          ...editingAddress,
          ...values,
        });
        setSelectedAddressId(updated.id);
      } else {
        const created = await addAddress(values);
        setSelectedAddressId(created.id);
      }

      setFormMode('none');
      setEditingAddress(null);
      setGpsPrefill(null);
      setStep('summary');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to save delivery address.'
      );
    }
  };

  const handleContinueFromSavedList = () => {
    if (!hasValidSelectedAddress) {
      showToast('Please select or add a valid delivery address');
      return;
    }
    if (!pincodeStatus.serviceable) {
      showToast(pincodeStatus.reason || 'Selected pincode is not serviceable.');
      return;
    }
    setStep('summary');
  };

  const handleProceedToPayment = () => {
    if (!hasValidSelectedAddress) {
      setStep('address');
      showToast('Please select a valid delivery address');
      return;
    }
    if (!pincodeStatus.serviceable) {
      setStep('address');
      showToast(pincodeStatus.reason || 'Selected pincode is not serviceable.');
      return;
    }
    setStep('payment');
  };

  const handlePlaceOrder = async () => {
    if (submitLockRef.current || isSubmittingPayment) return;

    if (!isOnline) {
      setPaymentFeedback({
        kind: 'failed',
        message:
          'You are currently offline. Please reconnect to the internet to complete Cashfree checkout.',
      });
      return;
    }

    if (!hasValidSelectedAddress || !selectedAddress) {
      setStep('address');
      showToast('Delivery address is required before placing an order');
      return;
    }

    setPaymentFeedback(null);

    const checkoutItems = cart.map((item) => ({
      productId: item.productId,
      packSize: item.packSize,
      quantity: item.quantity,
    }));

    // Live Backend + Cashfree Production Checkout Flow
    submitLockRef.current = true;
    setIsSubmittingPayment(true);
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      setSubmittingLabel('Creating Payment Order...');
      const visitorId = getAnalyticsVisitorId();
      const orderSession = await createPaymentOrder(
        {
          items: checkoutItems,
          addressId: selectedAddress.id,
          address: selectedAddress,
          currency: 'INR',
          idempotencyKey,
          ...(visitorId ? { analyticsVisitorId: visitorId } : {}),
        },
        controller.signal
      );

      setSubmittingLabel('Opening Cashfree Checkout...');
      const checkoutOutcome = await openCashfreeCheckout(orderSession);

      if (checkoutOutcome.status === 'redirecting') {
        return;
      }

      if (checkoutOutcome.status === 'cancelled') {
        setPaymentFeedback({
          kind: 'cancelled',
          message: checkoutOutcome.message,
        });
        return;
      }

      setSubmittingLabel('Verifying Payment...');
      try {
        const verification = await verifyPayment(
          {
            orderId: orderSession.orderId,
            paymentId: orderSession.paymentId,
            cashfreeOrderId: orderSession.cashfreeOrderId,
          },
          controller.signal
        );

        if (
          isVerifiedCapturedOnlinePayment({
            verified: verification.verified,
            captured: verification.captured,
            gatewayStatus: verification.gatewayStatus,
            paymentStatus: verification.paymentStatus,
            payment: verification.payment,
          })
        ) {
          recordOrderSuccess({
            ...verification.order,
            payment: verification.payment,
            paymentStatus: verification.paymentStatus,
          });
          void refreshOrders();
          navigate('order-success');
          return;
        }

        if (
          verification.paymentStatus === 'Pending' ||
          verification.gatewayStatus === 'PENDING' ||
          verification.gatewayStatus === 'ACTIVE'
        ) {
          setPaymentFeedback({
            kind: 'pending',
            message:
              verification.message ||
              'Payment is awaiting final confirmation from Cashfree. Check status below before retrying.',
            pendingPaymentId: orderSession.paymentId,
          });
          return;
        }

        setIdempotencyKey(createIdempotencyKey());
        setPaymentFeedback({
          kind: 'failed',
          message:
            (checkoutOutcome.status === 'failed' ? checkoutOutcome.message : '') ||
            verification.message ||
            'Payment verification failed on the server. No order was confirmed; please retry online payment.',
        });
      } catch (verifyErr) {
        if (controller.signal.aborted) return;
        setPaymentFeedback({
          kind: 'pending',
          message:
            verifyErr instanceof Error
              ? `${verifyErr.message} Your cart and address are safe — check payment status before placing another order.`
              : 'Network interruption while verifying payment. Check payment status before retrying.',
          pendingPaymentId: orderSession.paymentId,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (
        err instanceof ApiError &&
        (err.code === 'PAYMENT_SESSION_EXPIRED' ||
          err.code === 'ORDER_ALREADY_PAID' ||
          err.code === 'CASHFREE_ORDER_FAILED')
      ) {
        setIdempotencyKey(createIdempotencyKey());
      }
      setPaymentFeedback({
        kind: 'failed',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to start payment. Your cart and delivery address are preserved.',
      });
    } finally {
      submitLockRef.current = false;
      setIsSubmittingPayment(false);
    }
  };

  const handleCheckPendingPaymentStatus = async (paymentId: string) => {
    if (submitLockRef.current || isSubmittingPayment) return;
    if (!isOnline) {
      showToast('Reconnect to the internet to check payment status.');
      return;
    }
    submitLockRef.current = true;
    setIsSubmittingPayment(true);
    setSubmittingLabel('Checking Payment Status...');
    try {
      const statusRes = await getPaymentStatus(paymentId);
      if (
        statusRes.order &&
        isVerifiedCapturedOnlinePayment({
          verified: true,
          captured: statusRes.captured,
          gatewayStatus: statusRes.gatewayStatus,
          paymentStatus: statusRes.paymentStatus,
          payment: statusRes.order.payment,
          cashfreeOrderId: statusRes.cashfreeOrderId,
          cashfreePaymentId: statusRes.cashfreePaymentId,
        })
      ) {
        recordOrderSuccess(statusRes.order);
        navigate('order-success');
        return;
      }
      if (statusRes.paymentStatus === 'Failed') {
        setIdempotencyKey(createIdempotencyKey());
        setPaymentFeedback({
          kind: 'failed',
          message:
            'Payment failed at Cashfree. Your cart and delivery address are still saved — you can retry payment.',
        });
        return;
      }
      setPaymentFeedback({
        kind: 'pending',
        message:
          'Payment is still awaiting final webhook confirmation from Cashfree. Please check again shortly.',
        pendingPaymentId: paymentId,
      });
    } catch (err) {
      setPaymentFeedback({
        kind: 'pending',
        message:
          err instanceof Error
            ? err.message
            : 'Could not reach server to check payment status.',
        pendingPaymentId: paymentId,
      });
    } finally {
      submitLockRef.current = false;
      setIsSubmittingPayment(false);
    }
  };

  const stepIndex = step === 'address' ? 1 : step === 'summary' ? 2 : 3;

  const showMobileStickyCta =
    step !== 'address' || (!isNewCustomer && formMode === 'none');

  return (
    <div
      className={`max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-7 sm:pt-10 ${
        showMobileStickyCta ? 'pb-28 lg:pb-10' : 'pb-7 sm:pb-10'
      }`}
    >
      {!isOnline && (
        <div
          role="alert"
          className="mb-6 rounded-2xl bg-[#FDF5E4] border border-[#EED9AF] px-4 py-3 text-xs sm:text-sm text-[#7A4F0B] dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200 flex items-start gap-2.5"
        >
          <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            <strong>Internet connection required:</strong> Checkout, address updates, and Cashfree payments require an active connection. Your cart items remain safely saved until you reconnect.
          </span>
        </div>
      )}
      {/* 3-Step Checkout Progress Bar */}
      <div className="max-w-xl mx-auto mb-8 grid grid-cols-3 text-[11px] sm:text-xs font-semibold">
        <div className="relative flex justify-center">
          <div
            aria-hidden="true"
            className={`absolute top-4 left-1/2 right-[-50%] h-0.5 transition-colors ${
              stepIndex >= 2
                ? 'bg-[#3a6b35] dark:bg-[#56BD72]'
                : 'bg-[#EAE5D9] dark:bg-[#454C56]'
            }`}
          />
          <button
            type="button"
            onClick={() => setStep('address')}
            className="relative z-10 flex flex-col items-center gap-1.5 text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer px-1"
          >
            <span
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                stepIndex > 1
                  ? 'bg-[#3a6b35] dark:bg-[#2E8B57] text-white'
                  : 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white'
              }`}
            >
              {stepIndex > 1 ? <Check className="w-4 h-4" /> : '1'}
            </span>
            <span className="whitespace-nowrap">Delivery Address</span>
          </button>
        </div>

        <div className="relative flex justify-center">
          <div
            aria-hidden="true"
            className={`absolute top-4 left-1/2 right-[-50%] h-0.5 transition-colors ${
              stepIndex >= 3
                ? 'bg-[#3a6b35] dark:bg-[#56BD72]'
                : 'bg-[#EAE5D9] dark:bg-[#454C56]'
            }`}
          />
          <button
            type="button"
            disabled={!hasValidSelectedAddress}
            onClick={() => {
              if (hasValidSelectedAddress) setStep('summary');
            }}
            className={`relative z-10 flex flex-col items-center gap-1.5 px-1 ${
              hasValidSelectedAddress
                ? 'text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer'
                : 'text-neutral-400 dark:text-[#8E97A1] cursor-not-allowed'
            }`}
          >
            <span
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                stepIndex > 2
                  ? 'bg-[#3a6b35] dark:bg-[#2E8B57] text-white'
                  : stepIndex === 2
                    ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white'
                    : 'bg-[#EAE5D9] dark:bg-[#343A42] text-neutral-600 dark:text-[#B8C0C8]'
              }`}
            >
              {stepIndex > 2 ? <Check className="w-4 h-4" /> : '2'}
            </span>
            <span className="whitespace-nowrap">Order Summary</span>
          </button>
        </div>

        <div className="relative flex justify-center">
          <button
            type="button"
            disabled={!hasValidSelectedAddress || stepIndex < 2}
            onClick={() => {
              if (hasValidSelectedAddress && stepIndex >= 2) setStep('payment');
            }}
            className={`relative z-10 flex flex-col items-center gap-1.5 px-1 ${
              stepIndex >= 3
                ? 'text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer'
                : 'text-neutral-400 dark:text-[#8E97A1] cursor-not-allowed'
            }`}
          >
            <span
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                stepIndex === 3
                  ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white'
                  : 'bg-[#EAE5D9] dark:bg-[#343A42] text-neutral-600 dark:text-[#B8C0C8]'
              }`}
            >
              3
            </span>
            <span className="whitespace-nowrap">Payment</span>
          </button>
        </div>
      </div>

      {/* STEP 1: DELIVERY ADDRESS */}
      {step === 'address' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-8 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
                  Delivery Address
                </h1>
                <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
                  {isNewCustomer
                    ? 'Add where you would like your Barely Junk snack box delivered.'
                    : 'Choose a saved address or add a new delivery address.'}
                </p>
              </div>

              {!isNewCustomer && !showAddressForm && (
                <button
                  type="button"
                  onClick={openManualAddForm}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white dark:bg-[#262A2F] hover:bg-[#F6F3EA] dark:hover:bg-[#343A42] text-[#1D3F1E] dark:text-[#F4F6F4] border border-[#EAE5D9] dark:border-[#454C56] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Address Manually</span>
                </button>
              )}
            </div>

            {/* Returning customer quick GPS trigger when list is displayed */}
            {!isNewCustomer && !showAddressForm && (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={handleDetectLocationForNewAddress}
                  disabled={detectingTopGps}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#e8f0e6] hover:bg-[#dce8d8] text-[#234d1d] border border-[#cde0c8] dark:bg-[#223A2C] dark:hover:bg-[#264230] dark:text-[#8FE09F] dark:border-[#3B7A54] text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-70"
                >
                  {detectingTopGps ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <LocateFixed className="w-4 h-4" />
                  )}
                  <span>
                    {detectingTopGps
                      ? 'Detecting Current Location...'
                      : 'Use My Current Location'}
                  </span>
                </button>
                {topGpsError && (
                  <p className="text-xs font-medium text-red-600 dark:text-red-400">{topGpsError}</p>
                )}
              </div>
            )}

            {/* Add / Edit Address Form (Shown directly for new users, or when toggled) */}
            {showAddressForm && (
              <AddressForm
                key={formKey}
                title={
                  formMode === 'edit'
                    ? 'Edit Delivery Address'
                    : isNewCustomer
                      ? 'Add Your Delivery Address'
                      : 'Add New Address'
                }
                initialValues={editingAddress ?? gpsPrefill ?? undefined}
                defaultName={user.name}
                defaultPhone={user.phone}
                submitLabel="Save Address & Continue"
                onSubmit={handleSaveAddressFromForm}
                onCancel={
                  isNewCustomer
                    ? undefined
                    : () => {
                        setFormMode('none');
                        setEditingAddress(null);
                        setGpsPrefill(null);
                      }
                }
              />
            )}

            {/* Saved Addresses List (Shown first for returning customers) */}
            {!isNewCustomer && (
              <div className="space-y-3">
                {addresses.map((addr) => {
                  const selected = selectedAddressId === addr.id;
                  return (
                    <div
                      key={addr.id}
                      onClick={() => setSelectedAddressId(addr.id)}
                      className={`bg-white dark:bg-[#262A2F] p-4 sm:p-5 rounded-2xl border transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#3a6b35] ring-1 ring-[#3a6b35]/20 dark:border-[#6DD184] dark:ring-[#6DD184]/25'
                          : 'border-[#EAE5D9] hover:border-[#CBB891] dark:border-[#353A41] dark:hover:border-[#5B636E]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <input
                            type="radio"
                            name="delivery-address"
                            checked={selected}
                            onChange={() => setSelectedAddressId(addr.id)}
                            className="mt-1 accent-[#3a6b35] dark:accent-[#6DD184] w-4 h-4 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                {addr.fullName}
                              </span>
                              <span className="px-2 py-0.5 rounded-md bg-[#F6F3EA] border border-[#EAE5D9] text-[11px] font-semibold text-neutral-700 dark:bg-[#343A42] dark:border-[#454C56] dark:text-[#E2E6EA]">
                                {addr.label}
                              </span>
                              {addr.isDefault && (
                                <span className="text-[11px] font-semibold text-[#3a6b35] dark:text-[#8FE09F]">
                                  Default
                                </span>
                              )}
                            </div>

                            <p className="text-xs sm:text-sm text-neutral-700 dark:text-[#CCD3DA] mt-1 leading-relaxed">
                              {formatFullAddress(addr)}
                            </p>

                            <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] mt-1 tabular-nums">
                              Mobile: {addr.phone}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditForm(addr);
                            }}
                            aria-label={`Edit address for ${addr.fullName}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#3a6b35] hover:bg-[#e8f0e6] dark:text-[#8FE09F] dark:hover:bg-[#223A2C] transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (formMode === 'edit' && editingAddress?.id === addr.id) {
                                setFormMode('none');
                                setEditingAddress(null);
                                setGpsPrefill(null);
                              }
                              void deleteAddress(addr.id).catch((err) =>
                                showToast(
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to delete address.'
                                )
                              );
                            }}
                            aria-label={`Delete address for ${addr.fullName}`}
                            className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:text-[#9AA3AD] dark:hover:text-red-400 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Pincode Serviceability Warning for Selected Address */}
            {!isNewCustomer && formMode === 'none' && hasValidSelectedAddress && !pincodeStatus.serviceable && (
              <div
                role="alert"
                className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-xs sm:text-sm text-red-800 dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-300 flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Pincode Not Serviceable</p>
                  <p className="mt-0.5">{pincodeStatus.reason}</p>
                </div>
              </div>
            )}

            {/* Continue Button for Returning Customers */}
            {!isNewCustomer && formMode === 'none' && (
              <div className="pt-1 hidden lg:flex justify-end">
                <button
                  type="button"
                  disabled={!hasValidSelectedAddress || !pincodeStatus.serviceable}
                  onClick={handleContinueFromSavedList}
                  className="w-full sm:w-auto px-7 py-3.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] disabled:bg-neutral-300 disabled:dark:bg-[#363C44] disabled:dark:text-[#8E97A1] disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>Continue to Order Summary</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Right Mini Price Card */}
          <aside className="lg:col-span-4 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 lg:sticky lg:top-24 space-y-4 transition-colors">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Bag Summary
              </h2>
              <span className="text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                {itemCount} {itemCount === 1 ? 'item' : 'items'}
              </span>
            </div>

            <div className="space-y-2.5 text-sm border-t border-[#EAE6DC] dark:border-[#353A41] pt-3">
              <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                <span>Items total</span>
                <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                  ₹{subtotal}
                </span>
              </div>
              <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                <span>Delivery charge</span>
                {deliveryFee === 0 ? (
                  <span className="font-bold text-[#3a6b35] dark:text-[#8FE09F]">FREE</span>
                ) : (
                  <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                    ₹{deliveryFee}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                <span>Handling charge</span>
                <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                  ₹{handlingFee}
                </span>
              </div>
              {storeSettings.gstEnabled && (storeSettings.gstRatePercent ?? 0) > 0 && (
                <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                  <span>
                    GST ({storeSettings.gstRatePercent}%
                    {storeSettings.pricesIncludeGst !== false ? ' incl.' : ''})
                  </span>
                  <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                    ₹{tax}
                  </span>
                </div>
              )}
              <div className="pt-3 border-t border-[#EAE6DC] dark:border-[#353A41] flex items-center justify-between">
                <span className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                  Grand Total
                </span>
                <span className="font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                  ₹{total}
                </span>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* STEP 2: ORDER SUMMARY */}
      {step === 'summary' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-7 space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
                  Order Summary
                </h1>
                <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
                  Verify your delivery address and items before payment.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStep('address')}
                className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-neutral-600 hover:text-[#1D3F1E] dark:text-[#B8C0C8] dark:hover:text-[#F4F6F4] cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back</span>
              </button>
            </div>

            {/* Selected Address Banner */}
            <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 transition-colors">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F] uppercase tracking-wider">
                    <MapPin className="w-3.5 h-3.5" />
                    <span>Delivering To</span>
                  </div>
                  {selectedAddress ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <p className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          {selectedAddress.fullName}
                        </p>
                        <span className="px-2 py-0.5 rounded-md bg-[#F6F3EA] border border-[#EAE5D9] text-[11px] font-semibold text-neutral-700 dark:bg-[#343A42] dark:border-[#454C56] dark:text-[#E2E6EA]">
                          {selectedAddress.label}
                        </span>
                      </div>
                      <p className="text-sm text-neutral-700 dark:text-[#CCD3DA]">
                        {formatAddressStreet(selectedAddress)}
                      </p>
                      <p className="text-sm text-neutral-700 dark:text-[#CCD3DA]">
                        {selectedAddress.city}, {selectedAddress.state} -{' '}
                        <span className="tabular-nums">{selectedAddress.pincode}</span>
                      </p>
                      <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] pt-0.5 tabular-nums">
                        Mobile: {selectedAddress.phone}
                      </p>
                    </>
                  ) : (
                    <p className="text-sm text-red-600 dark:text-red-400 font-medium">
                      No delivery address selected.
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setStep('address')}
                  className="px-3.5 py-2 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] text-[#1D3F1E] dark:border-[#454C56] dark:bg-[#2E3339] dark:hover:bg-[#343A42] dark:text-[#F4F6F4] text-xs font-semibold transition-colors cursor-pointer shrink-0"
                >
                  Change Address
                </button>
              </div>
            </section>

            {/* Cart Items List */}
            <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] divide-y divide-[#EAE6DC]/70 dark:divide-[#353A41] transition-colors">
              {cart.map((item) => {
                const product = resolveProductById(products, item.productId);
                const unitPrice = getPackPricing(product, item.packSize)?.price ?? 0;
                const lineTotal = unitPrice * item.quantity;
                return (
                  <div
                    key={`${item.productId}-${item.packSize}`}
                    className="p-4 flex items-center gap-3.5"
                  >
                    <div className="w-14 h-14 rounded-xl bg-white dark:bg-white border border-[#EAE5D9] dark:border-[#454C56] p-1.5 shrink-0">
                      <ProductImage
                        src={product.image}
                        alt={product.name}
                        className="w-full h-full object-contain mix-blend-multiply dark:mix-blend-normal"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-display text-sm font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                        {product.name}
                      </p>
                      <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] mt-0.5">
                        Pack: {item.packSize} · Qty: {item.quantity}
                      </p>
                    </div>
                    <span className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                      ₹{lineTotal}
                    </span>
                  </div>
                );
              })}
            </section>
          </div>

          {/* Price Details & Proceed CTA */}
          <aside className="lg:col-span-5 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 lg:sticky lg:top-24 transition-colors">
            <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4] mb-4">
              Bill Details
            </h2>

            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                <span className="inline-flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-neutral-400 dark:text-[#8E97A1]" />
                  <span>Items total ({itemCount})</span>
                </span>
                <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                  ₹{subtotal}
                </span>
              </div>
              <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                <span className="inline-flex items-center gap-2">
                  <Truck className="w-4 h-4 text-neutral-400 dark:text-[#8E97A1]" />
                  <span>Delivery Charges</span>
                </span>
                {deliveryFee === 0 ? (
                  <span className="font-bold text-[#3a6b35] dark:text-[#8FE09F]">FREE</span>
                ) : (
                  <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                    ₹{deliveryFee}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                <span className="inline-flex items-center gap-2">
                  <Info className="w-4 h-4 text-neutral-400 dark:text-[#8E97A1]" />
                  <span>Handling Charge</span>
                </span>
                <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                  ₹{handlingFee}
                </span>
              </div>
              {storeSettings.gstEnabled && (storeSettings.gstRatePercent ?? 0) > 0 && (
                <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                  <span>
                    GST ({storeSettings.gstRatePercent}%
                    {storeSettings.pricesIncludeGst !== false ? ' incl.' : ''})
                  </span>
                  <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                    ₹{tax}
                  </span>
                </div>
              )}
              <div className="pt-3 border-t border-[#EAE6DC] dark:border-[#353A41] flex items-center justify-between">
                <span className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                  Total Payable
                </span>
                <span className="font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                  ₹{total}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={!hasValidSelectedAddress || !pincodeStatus.serviceable}
              onClick={handleProceedToPayment}
              className="mt-6 w-full py-3.5 px-5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] disabled:bg-neutral-300 disabled:dark:bg-[#363C44] disabled:dark:text-[#8E97A1] disabled:cursor-not-allowed text-white text-sm font-semibold hidden lg:inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <span>Proceed to Payment</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </aside>
        </div>
      )}

      {/* STEP 3: PAYMENT */}
      {step === 'payment' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-7 space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
                  Payment
                </h1>
                <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
                  Prepaid online checkout via Cashfree Payments (UPI, Cards &amp; Net Banking).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStep('summary')}
                className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-neutral-600 hover:text-[#1D3F1E] dark:text-[#B8C0C8] dark:hover:text-[#F4F6F4] cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Order Summary</span>
              </button>
            </div>

            {/* Compact Address Strip with Change Address */}
            {selectedAddress && (
              <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 transition-colors">
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F] truncate">
                    Delivering to {selectedAddress.fullName} ({selectedAddress.label})
                  </p>
                  <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] truncate mt-0.5">
                    {formatFullAddress(selectedAddress)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setStep('address')}
                  className="text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] underline underline-offset-4 hover:text-[#3a6b35] dark:hover:text-[#8FE09F] cursor-pointer shrink-0"
                >
                  Change Address
                </button>
              </div>
            )}

            {!storeSettings.isStoreOpen && (
              <div className="rounded-2xl border border-red-200 bg-red-50 dark:border-red-800/60 dark:bg-red-950/40 p-4 text-xs sm:text-sm text-red-800 dark:text-red-300">
                <p className="font-bold">Orders Temporarily Paused</p>
                <p className="mt-0.5">{storeSettings.closureNotice}</p>
              </div>
            )}

            {isBelowMinOrder && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 dark:border-amber-800/60 dark:bg-amber-950/40 p-4 text-xs sm:text-sm text-amber-900 dark:text-amber-200">
                <p className="font-bold">Minimum Order Subtotal Required</p>
                <p className="mt-0.5">
                  Add ₹{Math.ceil(storeSettings.minOrderValueRupees - subtotal)} more to reach our ₹
                  {storeSettings.minOrderValueRupees} minimum order subtotal.
                </p>
              </div>
            )}

            {!cashfreeConfigured && (
              <div
                role="status"
                className="rounded-2xl border border-[#EED9AF] bg-[#FDF5E4] dark:border-amber-800/60 dark:bg-amber-950/40 p-4 text-xs sm:text-sm text-[#7A4F0B] dark:text-amber-200"
              >
                <p className="font-bold">Online Payments Temporarily Unavailable</p>
                <p className="mt-0.5 leading-relaxed">
                  Cashfree Production gateway credentials are not configured on the server yet. Your cart and delivery address are saved safely — prepaid checkout will activate as soon as production credentials are enabled.
                </p>
              </div>
            )}

            {cashfreeConfigured && !storeSettings.enableOnlinePayment && (
              <div
                role="status"
                className="rounded-2xl border border-[#EED9AF] bg-[#FDF5E4] dark:border-amber-800/60 dark:bg-amber-950/40 p-4 text-xs sm:text-sm text-[#7A4F0B] dark:text-amber-200"
              >
                <p className="font-bold">Online Payment Temporarily Disabled</p>
                <p className="mt-0.5">
                  Store online payments are currently paused by the administrator.
                </p>
              </div>
            )}

            {/* Payment Method Options */}
            <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] divide-y divide-[#EAE6DC]/70 dark:divide-[#353A41] transition-colors">
              {enabledPaymentOptions.map((option) => {
                const selected = paymentMethod === option.id;
                return (
                  <label
                    key={option.id}
                    className="flex items-center justify-between gap-3 px-4 py-4 cursor-pointer hover:bg-[#FBF9F4] dark:hover:bg-[#2E3339] first:rounded-t-2xl last:rounded-b-2xl transition-colors"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <input
                        type="radio"
                        name="payment-method"
                        checked={selected}
                        disabled={isSubmittingPayment}
                        onChange={() => {
                          setPaymentMethod(option.id);
                          setPaymentFeedback(null);
                        }}
                        className="mt-1 accent-[#3a6b35] dark:accent-[#6DD184] w-4 h-4 shrink-0"
                      />
                      <div className="min-w-0">
                        <span className="block font-display text-sm font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          {option.label}
                        </span>
                        <span className="block text-xs text-neutral-500 dark:text-[#9AA3AD] mt-0.5">
                          {option.subtitle}
                        </span>
                      </div>
                    </div>
                    <div className="shrink-0">{option.badge}</div>
                  </label>
                );
              })}
            </section>

            {/* Cashfree Payment Error, Cancellation or Pending Banner */}
            {paymentFeedback && (
              <div
                role="alert"
                className={`rounded-2xl border p-4 space-y-3 ${
                  paymentFeedback.kind === 'failed'
                    ? 'bg-red-50 border-red-200 text-red-900 dark:bg-red-950/40 dark:border-red-800/60 dark:text-red-300'
                    : 'bg-[#FDF5E4] border-[#EED9AF] text-[#7A4F0B] dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="text-xs sm:text-sm space-y-1">
                    <p className="font-bold">
                      {paymentFeedback.kind === 'cancelled'
                        ? 'Payment Cancelled'
                        : paymentFeedback.kind === 'pending'
                          ? 'Payment Confirmation Pending'
                          : 'Payment Failed'}
                    </p>
                    <p className="leading-relaxed">{paymentFeedback.message}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
                  {paymentFeedback.kind === 'pending' &&
                  paymentFeedback.pendingPaymentId ? (
                    <button
                      type="button"
                      disabled={isSubmittingPayment}
                      onClick={() =>
                        handleCheckPendingPaymentStatus(
                          paymentFeedback.pendingPaymentId!
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Check Payment Status</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isSubmittingPayment || checkoutBlockedByStore}
                      onClick={handlePlaceOrder}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Retry Online Payment</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <aside className="lg:col-span-5 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 lg:sticky lg:top-24 transition-colors">
            <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4] mb-4">
              Payment Summary
            </h2>

            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                <span>Items total ({itemCount})</span>
                <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                  ₹{subtotal}
                </span>
              </div>
              <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                <span>Delivery Charges</span>
                {deliveryFee === 0 ? (
                  <span className="font-bold text-[#3a6b35] dark:text-[#8FE09F]">FREE</span>
                ) : (
                  <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                    ₹{deliveryFee}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                <span>Handling Charge</span>
                <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                  ₹{handlingFee}
                </span>
              </div>
              {storeSettings.gstEnabled && (storeSettings.gstRatePercent ?? 0) > 0 && (
                <div className="flex items-center justify-between text-neutral-600 dark:text-[#B8C0C8]">
                  <span>
                    GST ({storeSettings.gstRatePercent}%
                    {storeSettings.pricesIncludeGst !== false ? ' incl.' : ''})
                  </span>
                  <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                    ₹{tax}
                  </span>
                </div>
              )}
              <div className="pt-3 border-t border-[#EAE6DC] dark:border-[#353A41] flex items-center justify-between">
                <span className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                  Total Payable
                </span>
                <span className="font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                  ₹{total}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={!hasValidSelectedAddress || isSubmittingPayment || checkoutBlockedByStore}
              onClick={handlePlaceOrder}
              className="mt-6 w-full py-3.5 px-5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] disabled:bg-neutral-300 disabled:dark:bg-[#363C44] disabled:dark:text-[#8E97A1] disabled:cursor-not-allowed text-white text-sm font-semibold hidden lg:inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {isSubmittingPayment ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{submittingLabel}</span>
                </>
              ) : (
                <>
                  <span>
                    {!isOnline
                      ? 'Reconnect to Pay Online'
                      : onlineCheckoutReady
                        ? 'Pay Securely with Cashfree'
                        : 'Online Payment Unavailable'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </aside>
        </div>
      )}

      {/* Mobile-only Sticky Bottom Checkout Action Bar */}
      {showMobileStickyCta && (
        <div className="lg:hidden fixed inset-x-0 bottom-0 z-30 bg-white/95 dark:bg-[#1F2327]/95 backdrop-blur-sm border-t border-[#EAE5D9] dark:border-[#353A41] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-6px_20px_rgba(29,63,30,0.08)] dark:shadow-[0_-6px_24px_rgba(0,0,0,0.45)] transition-colors">
          <div className="flex items-center gap-3">
            <div className="shrink-0 leading-tight">
              <span className="block font-display text-lg font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                ₹{total}
              </span>
              <span className="block text-[10px] font-semibold tracking-wider text-neutral-500 dark:text-[#9AA3AD] uppercase">
                Total
              </span>
            </div>

            {step === 'address' && (
              <button
                type="button"
                disabled={!hasValidSelectedAddress || !pincodeStatus.serviceable}
                onClick={handleContinueFromSavedList}
                className="flex-1 min-w-0 py-3 px-4 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] disabled:bg-neutral-300 disabled:dark:bg-[#363C44] disabled:dark:text-[#8E97A1] disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <span className="truncate">Continue</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
            )}

            {step === 'summary' && (
              <button
                type="button"
                disabled={!hasValidSelectedAddress || !pincodeStatus.serviceable}
                onClick={handleProceedToPayment}
                className="flex-1 min-w-0 py-3 px-4 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] disabled:bg-neutral-300 disabled:dark:bg-[#363C44] disabled:dark:text-[#8E97A1] disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <span className="truncate">Proceed to Payment</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
            )}

            {step === 'payment' && (
              <button
                type="button"
                disabled={!hasValidSelectedAddress || isSubmittingPayment || checkoutBlockedByStore}
                onClick={handlePlaceOrder}
                className="flex-1 min-w-0 py-3 px-4 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] disabled:bg-neutral-300 disabled:dark:bg-[#363C44] disabled:dark:text-[#8E97A1] disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                {isSubmittingPayment ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span className="truncate">{submittingLabel}</span>
                  </>
                ) : (
                  <>
                    <span className="truncate">
                      {!isOnline
                        ? 'Reconnect to Pay'
                        : onlineCheckoutReady
                          ? 'Pay with Cashfree'
                          : 'Payment Unavailable'}
                    </span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
