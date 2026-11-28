import React, { useEffect, useState } from 'react';
import { LayoutDashboard, Loader2, Lock, ShieldCheck, User as UserIcon } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { extractMobileDigits } from '../utils/address';

export const AccountPage: React.FC = () => {
  const { isAuthenticated, user, updateUserProfile, navigate } = useStore();

  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(user.name);
    setPhone(user.phone);
    setFormError('');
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
    </div>
  );
};
