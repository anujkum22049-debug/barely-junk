import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  User as UserIcon,
} from 'lucide-react';
import { SavedAddressesSection } from '../components/SavedAddressesSection';
import { useStore } from '../context/StoreContext';
import { extractMobileDigits } from '../utils/address';

export const AccountPage: React.FC = () => {
  const { isAuthenticated, user, updateUserProfile, logoutAll, navigate } = useStore();

  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);
  const [loggingOutAll, setLoggingOutAll] = useState(false);
  const [logoutAllError, setLogoutAllError] = useState('');

  useEffect(() => {
    setName(user.name);
    setPhone(user.phone);
    setFormError('');
  }, [user]);

  if (!isAuthenticated) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-7 sm:p-9 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#e8f0e6] dark:bg-[#223A2C] text-[#3a6b35] dark:text-[#8FE09F] flex items-center justify-center">
            <Lock className="w-7 h-7" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
            Sign in to view your profile
          </h1>
          <p className="text-sm text-neutral-600 dark:text-[#B8C0C8]">
            Access your Barely Junk profile, saved addresses, and order history.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => navigate('auth')}
              className="px-6 py-3 rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] text-white text-sm font-semibold transition-colors cursor-pointer"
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
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10 space-y-8">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
          Profile
        </h1>
      </div>

      <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-6 mb-6 border-b border-[#EAE6DC] dark:border-[#353A41]">
          <div className="flex items-center gap-4 min-w-0">
            <div className="w-14 h-14 rounded-full bg-[#e8f0e6] dark:bg-[#223A2C] text-[#1D3F1E] dark:text-[#8FE09F] font-display text-lg font-extrabold flex items-center justify-center shrink-0">
              {initials || <UserIcon className="w-6 h-6" />}
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                {user.name}
              </h2>
              <p className="text-xs sm:text-sm text-neutral-500 dark:text-[#B8C0C8] truncate">{user.email}</p>
            </div>
          </div>

          {user.role === 'admin' && (
            <button
              type="button"
              onClick={() => navigate('admin')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#369D63] text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <LayoutDashboard className="w-3.5 h-3.5" />
              <span>Admin Console</span>
            </button>
          )}
        </div>

        <form onSubmit={handleSaveProfile} noValidate className="space-y-4">
          <div>
            <label
              htmlFor="profile-name"
              className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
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
              className="w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border border-[#EAE5D9] dark:border-[#454C56] rounded-xl text-[#101410] dark:text-[#F4F6F4] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
            />
          </div>

          <div>
            <label
              htmlFor="profile-email"
              className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
            >
              Verified Email Address
            </label>
            <input
              id="profile-email"
              type="email"
              value={user.email}
              disabled
              readOnly
              className="w-full px-3.5 py-2.5 text-sm bg-neutral-100 dark:bg-[#22262B] text-neutral-600 dark:text-[#9AA3AD] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl cursor-not-allowed"
            />
          </div>

          <div>
            <label
              htmlFor="profile-phone"
              className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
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
              className="w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border border-[#EAE5D9] dark:border-[#454C56] rounded-xl text-[#101410] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184] tabular-nums"
            />
          </div>

          {formError && (
            <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
              {formError}
            </p>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving}
              className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{saving ? 'Saving...' : 'Save Profile'}</span>
            </button>
          </div>
        </form>
      </section>

      <SavedAddressesSection />

      <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-6 sm:p-8 space-y-4">
        <div className="space-y-1">
          <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
            Account Security
          </h2>
          <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8]">
            Sign out of every browser and device currently logged into your account.
          </p>
        </div>

        {logoutAllError && (
          <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
            {logoutAllError}
          </p>
        )}

        {!confirmLogoutAll ? (
          <button
            type="button"
            onClick={() => {
              setLogoutAllError('');
              setConfirmLogoutAll(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-950/60 text-red-700 dark:text-red-300 text-sm font-semibold transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Log Out From All Devices</span>
          </button>
        ) : (
          <div className="p-4 rounded-xl border border-red-200 dark:border-red-800/60 bg-red-50/70 dark:bg-red-950/40 space-y-3">
            <p className="text-xs sm:text-sm text-red-900 dark:text-red-200 font-medium">
              Are you sure? You will be signed out here and on all other devices immediately.
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={loggingOutAll}
                onClick={async () => {
                  setLoggingOutAll(true);
                  setLogoutAllError('');
                  const res = await logoutAll();
                  if (!res.ok) {
                    setLogoutAllError(res.message);
                    setLoggingOutAll(false);
                  }
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-red-700 hover:bg-red-800 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                {loggingOutAll && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{loggingOutAll ? 'Signing Out...' : 'Yes, Log Out Everywhere'}</span>
              </button>
              <button
                type="button"
                disabled={loggingOutAll}
                onClick={() => {
                  setConfirmLogoutAll(false);
                  setLogoutAllError('');
                }}
                className="px-4 py-2 rounded-xl border border-neutral-300 dark:border-[#454C56] bg-white dark:bg-[#2E3339] hover:bg-neutral-50 dark:hover:bg-[#363C44] text-neutral-700 dark:text-[#F4F6F4] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
