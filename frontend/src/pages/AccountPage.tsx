import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  LayoutDashboard,
  Loader2,
  Lock,
  ShieldCheck,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { anonymizeAccountRequest } from '../services/authService';
import { extractMobileDigits } from '../utils/address';

export const AccountPage: React.FC = () => {
  const { isAuthenticated, user, updateUserProfile, logout, showToast, navigate } = useStore();

  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const [deleteConfirmEmail, setDeleteConfirmEmail] = useState('');
  const [deleteAcknowledged, setDeleteAcknowledged] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  useEffect(() => {
    setName(user.name);
    setPhone(user.phone);
    setFormError('');
    setDeleteConfirmEmail('');
    setDeleteAcknowledged(false);
    setDeleteError('');
  }, [user]);

  if (!isAuthenticated) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="bg-white rounded-2xl border border-[#EAE5D9] p-7 sm:p-9 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#e8f0e6] text-[#3a6b35] flex items-center justify-center">
            <Lock className="w-7 h-7" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-[#1D3F1E]">
            Sign in to view your profile
          </h1>
          <p className="text-sm text-neutral-600">
            Access your Barely Junk profile, saved addresses, and order history.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => navigate('auth')}
              className="px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Sign In
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const trimmedName = name.trim();
    const trimmedPhone = phone.trim();

    if (trimmedName.length < 2) {
      setFormError('Please enter your full name (at least 2 characters).');
      return;
    }
    if (trimmedPhone.length > 0 && extractMobileDigits(trimmedPhone).length < 10) {
      setFormError('Enter a valid 10-digit mobile number or leave it blank.');
      return;
    }

    setFormError('');
    setSaving(true);
    try {
      const res = await updateUserProfile({
        name: trimmedName,
        phone: trimmedPhone,
      });
      if (!res.ok) {
        setFormError(res.message);
      }
    } finally {
      setSaving(false);
    }
  };

  const initials = user.name
    .split(' ')
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10 space-y-6">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] tracking-tight">
          Profile
        </h1>
        <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
          View and update your Barely Junk account details.
        </p>
      </div>

      <section className="bg-white rounded-2xl border border-[#EAE5D9] p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-6 mb-6 border-b border-[#EAE6DC]">
          <div className="flex items-center gap-4 min-w-0">
            <div className="w-14 h-14 rounded-full bg-[#e8f0e6] text-[#1D3F1E] font-display text-lg font-extrabold flex items-center justify-center shrink-0">
              {initials || <UserIcon className="w-6 h-6" />}
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-lg font-bold text-[#1D3F1E] truncate">
                {user.name}
              </h2>
              <p className="text-xs sm:text-sm text-neutral-500 truncate">{user.email}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#e8f0e6] text-[#2c5228] text-xs font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{user.role === 'admin' ? 'Admin Account' : 'Verified Member'}</span>
            </span>

            {user.role === 'admin' && (
              <button
                type="button"
                onClick={() => navigate('admin')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <LayoutDashboard className="w-3.5 h-3.5" />
                <span>Admin Console</span>
              </button>
            )}
          </div>
        </div>

        <form onSubmit={handleSaveProfile} noValidate className="space-y-4">
          <div>
            <label
              htmlFor="profile-name"
              className="block text-xs font-semibold text-neutral-700 mb-1"
            >
              Username / Full Name
            </label>
            <input
              id="profile-name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (formError) setFormError('');
              }}
              className="w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl focus:outline-none focus:bg-white focus:border-[#3a6b35]"
            />
          </div>

          <div>
            <label
              htmlFor="profile-email"
              className="block text-xs font-semibold text-neutral-700 mb-1"
            >
              Verified Email Address
            </label>
            <input
              id="profile-email"
              type="email"
              value={user.email}
              disabled
              readOnly
              className="w-full px-3.5 py-2.5 text-sm bg-neutral-100 text-neutral-600 border border-[#EAE5D9] rounded-xl cursor-not-allowed"
            />
          </div>

          <div>
            <label
              htmlFor="profile-phone"
              className="block text-xs font-semibold text-neutral-700 mb-1"
            >
              Delivery Contact Phone (Optional)
            </label>
            <input
              id="profile-phone"
              type="tel"
              value={phone}
              placeholder="+91 98765 43210"
              onChange={(e) => {
                setPhone(e.target.value);
                if (formError) setFormError('');
              }}
              className="w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl focus:outline-none focus:bg-white focus:border-[#3a6b35] tabular-nums"
            />
          </div>

          {formError && (
            <p role="alert" className="text-xs font-medium text-red-600">
              {formError}
            </p>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving}
              className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{saving ? 'Saving...' : 'Save Profile'}</span>
            </button>
          </div>
        </form>
      </section>

      <section className="bg-white rounded-2xl border border-[#EAE5D9] p-6 sm:p-8 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-red-50 text-red-700 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-[#1D3F1E]">
              Privacy & Account Deletion
            </h2>
            <p className="text-xs text-neutral-600 mt-0.5 leading-relaxed">
              Permanently anonymize your profile name, email, phone number, saved addresses, active sessions, and cart. Past completed orders, payment references, and tax/GST records are lawfully retained without personal contact details.
            </p>
          </div>
        </div>

        {user.role === 'admin' ? (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
            Administrator accounts are protected from self-deletion to preserve operational audit integrity.
          </p>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (deletingAccount) return;
              if (!deleteAcknowledged) {
                setDeleteError('Please check the confirmation box before continuing.');
                return;
              }
              if (deleteConfirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
                setDeleteError('Please type your exact account email address to confirm.');
                return;
              }
              setDeleteError('');
              setDeletingAccount(true);
              try {
                const res = await anonymizeAccountRequest({
                  confirm: true,
                  confirmEmail: deleteConfirmEmail.trim(),
                });
                showToast(res.message);
                await logout();
              } catch (err) {
                setDeleteError(
                  err instanceof Error
                    ? err.message
                    : 'Unable to anonymize your account right now.'
                );
              } finally {
                setDeletingAccount(false);
              }
            }}
            className="space-y-3 pt-1"
          >
            <div>
              <label
                htmlFor="delete-confirm-email"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Type your email ({user.email}) to confirm
              </label>
              <input
                id="delete-confirm-email"
                type="email"
                value={deleteConfirmEmail}
                onChange={(e) => {
                  setDeleteConfirmEmail(e.target.value);
                  if (deleteError) setDeleteError('');
                }}
                placeholder={user.email}
                className="w-full px-3.5 py-2 text-sm bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl focus:outline-none focus:bg-white focus:border-red-400"
              />
            </div>

            <label className="flex items-start gap-2.5 text-xs text-neutral-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={deleteAcknowledged}
                onChange={(e) => {
                  setDeleteAcknowledged(e.target.checked);
                  if (deleteError) setDeleteError('');
                }}
                className="mt-0.5 accent-red-700"
              />
              <span>
                I understand this will sign me out immediately and permanently erase my saved profile, addresses, and shopping cart.
              </span>
            </label>

            {deleteError && (
              <p role="alert" className="text-xs font-medium text-red-600">
                {deleteError}
              </p>
            )}

            <button
              type="submit"
              disabled={deletingAccount}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-800 text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
            >
              {deletingAccount ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              <span>{deletingAccount ? 'Anonymizing Account...' : 'Delete & Anonymize My Profile'}</span>
            </button>
          </form>
        )}
      </section>
    </div>
  );
};
