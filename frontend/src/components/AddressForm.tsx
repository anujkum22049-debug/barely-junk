import React, { useRef, useState } from 'react';
import {
  Briefcase,
  Home,
  Loader2,
  LocateFixed,
  MapPin,
  PenLine,
} from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { Address } from '../types';
import { extractMobileDigits } from '../utils/address';
import { detectBrowserLiveLocation } from '../utils/geolocation';

interface AddressFormProps {
  title?: string;
  initialValues?: Partial<Address>;
  defaultName?: string;
  defaultPhone?: string;
  submitLabel?: string;
  onSubmit: (values: Omit<Address, 'id'>) => void;
  onCancel?: () => void;
}

type FieldErrors = Partial<
  Record<
    | 'fullName'
    | 'phone'
    | 'pincode'
    | 'houseBuilding'
    | 'streetArea'
    | 'city'
    | 'state',
    string
  >
>;

const ADDRESS_TYPES: {
  id: Address['label'];
  label: string;
  icon: React.ReactNode;
}[] = [
  { id: 'Home', label: 'Home', icon: <Home className="w-3.5 h-3.5" /> },
  { id: 'Work', label: 'Work', icon: <Briefcase className="w-3.5 h-3.5" /> },
  { id: 'Other', label: 'Other', icon: <MapPin className="w-3.5 h-3.5" /> },
];

export const AddressForm: React.FC<AddressFormProps> = ({
  title,
  initialValues,
  defaultName = '',
  defaultPhone = '',
  submitLabel = 'Save Address & Continue',
  onSubmit,
  onCancel,
}) => {
  const { showToast } = useStore();
  const fullNameRef = useRef<HTMLInputElement>(null);
  const houseRef = useRef<HTMLInputElement>(null);

  const [fullName, setFullName] = useState(
    initialValues?.fullName ?? defaultName
  );
  const [phone, setPhone] = useState(initialValues?.phone ?? defaultPhone);
  const [pincode, setPincode] = useState(initialValues?.pincode ?? '');
  const [houseBuilding, setHouseBuilding] = useState(
    initialValues?.houseBuilding ?? initialValues?.line1 ?? ''
  );
  const [streetArea, setStreetArea] = useState(
    initialValues?.streetArea ?? ''
  );
  const [landmark, setLandmark] = useState(initialValues?.landmark ?? '');
  const [city, setCity] = useState(initialValues?.city ?? '');
  const [stateName, setStateName] = useState(initialValues?.state ?? '');
  const [label, setLabel] = useState<Address['label']>(
    initialValues?.label ?? 'Home'
  );

  const [errors, setErrors] = useState<FieldErrors>({});
  const [locationError, setLocationError] = useState('');
  const [locationSuccess, setLocationSuccess] = useState('');
  const [detectingLocation, setDetectingLocation] = useState(false);

  const handleUseCurrentLocation = async () => {
    setLocationError('');
    setLocationSuccess('');
    setDetectingLocation(true);
    try {
      const detected = await detectBrowserLiveLocation();
      if (detected.houseBuilding) {
        setHouseBuilding(detected.houseBuilding);
      }
      if (detected.streetArea) {
        setStreetArea(detected.streetArea);
      }
      if (detected.city) {
        setCity(detected.city);
      }
      if (detected.state) {
        setStateName(detected.state);
      }
      if (detected.pincode) {
        setPincode(detected.pincode);
      }
      setErrors((prev) => ({
        ...prev,
        streetArea: detected.streetArea ? undefined : prev.streetArea,
        city: detected.city ? undefined : prev.city,
        state: detected.state ? undefined : prev.state,
        pincode: detected.pincode ? undefined : prev.pincode,
        houseBuilding: detected.houseBuilding ? undefined : prev.houseBuilding,
      }));
      setLocationSuccess(
        'Location detected. Please confirm your House/Flat/Building and contact details.'
      );
      showToast('Location filled from GPS');
      window.setTimeout(() => {
        if (!detected.houseBuilding) {
          houseRef.current?.focus();
        }
      }, 40);
    } catch (err) {
      setLocationError(
        err instanceof Error
          ? err.message
          : 'Unable to fetch your current location. Please enter your address manually.'
      );
    } finally {
      setDetectingLocation(false);
    }
  };

  const handleManualEntryFocus = () => {
    setLocationError('');
    setLocationSuccess('');
    fullNameRef.current?.focus();
  };

  const validate = (): boolean => {
    const nextErrors: FieldErrors = {};

    if (fullName.trim().length < 2) {
      nextErrors.fullName = 'Enter the recipient full name.';
    }

    const digits = extractMobileDigits(phone);
    if (digits.length < 10) {
      nextErrors.phone = 'Enter a valid 10-digit mobile number.';
    }

    if (!/^\d{6}$/.test(pincode.trim())) {
      nextErrors.pincode = 'Enter a valid 6-digit PIN code.';
    }

    if (!houseBuilding.trim()) {
      nextErrors.houseBuilding = 'Enter house, flat, or building details.';
    }

    if (!streetArea.trim()) {
      nextErrors.streetArea = 'Enter street, area, or locality.';
    }

    if (city.trim().length < 2) {
      nextErrors.city = 'Enter city name.';
    }

    if (stateName.trim().length < 2) {
      nextErrors.state = 'Enter state name.';
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    onSubmit({
      fullName: fullName.trim(),
      phone: phone.trim(),
      pincode: pincode.trim(),
      houseBuilding: houseBuilding.trim(),
      streetArea: streetArea.trim(),
      landmark: landmark.trim() || undefined,
      city: city.trim(),
      state: stateName.trim(),
      label,
      isDefault: initialValues?.isDefault,
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {title && (
            <h3 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
              {title}
            </h3>
          )}
          <p className="text-xs text-neutral-500 dark:text-[#B8C0C8] mt-0.5">
            Fill using GPS or enter your delivery address manually.
          </p>
        </div>

        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4] px-2.5 py-1.5 rounded-lg hover:bg-[#F6F3EA] dark:hover:bg-[#343A42] transition-colors cursor-pointer"
          >
            Cancel
          </button>
        )}
      </div>

      {/* Location Action Buttons */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={handleUseCurrentLocation}
          disabled={detectingLocation}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#e8f0e6] dark:bg-[#223A2C] hover:bg-[#dce8d8] dark:hover:bg-[#253F2D] text-[#234d1d] dark:text-[#8FE09F] border border-[#cde0c8] dark:border-[#3B7A54] text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-70"
        >
          {detectingLocation ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <LocateFixed className="w-4 h-4" />
          )}
          <span>
            {detectingLocation ? 'Detecting Location...' : 'Use My Current Location'}
          </span>
        </button>

        <button
          type="button"
          onClick={handleManualEntryFocus}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#F6F3EA] dark:bg-[#2E3339] hover:bg-[#ECE6D8] dark:hover:bg-[#363C44] text-[#1D3F1E] dark:text-[#F4F6F4] border border-[#EAE5D9] dark:border-[#454C56] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
        >
          <PenLine className="w-4 h-4 text-[#3a6b35] dark:text-[#6DD184]" />
          <span>Add Address Manually</span>
        </button>
      </div>

      {locationError && (
        <div
          role="alert"
          className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:text-red-300"
        >
          {locationError}
        </div>
      )}

      {locationSuccess && !locationError && (
        <div className="rounded-xl bg-[#e8f0e6]/70 dark:bg-[#223A2C] border border-[#cde0c8] dark:border-[#3B7A54] px-3.5 py-2.5 text-xs font-medium text-[#234d1d] dark:text-[#8FE09F]">
          {locationSuccess}
        </div>
      )}

      {/* Contact Fields */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <label
            htmlFor="addr-full-name"
            className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
          >
            Full Name *
          </label>
          <input
            ref={fullNameRef}
            id="addr-full-name"
            type="text"
            autoComplete="name"
            enterKeyHint="next"
            placeholder="e.g. Anuj Sharma"
            value={fullName}
            onChange={(e) => {
              setFullName(e.target.value);
              if (errors.fullName) setErrors((p) => ({ ...p, fullName: undefined }));
            }}
            className={`w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border rounded-xl text-[#101410] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] ${
              errors.fullName
                ? 'border-red-400 focus:border-red-500'
                : 'border-[#EAE5D9] dark:border-[#454C56] focus:border-[#3a6b35] dark:focus:border-[#6DD184]'
            }`}
          />
          {errors.fullName && (
            <p className="mt-1 text-[11px] font-medium text-red-600 dark:text-red-400">
              {errors.fullName}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="addr-mobile"
            className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
          >
            Mobile Number *
          </label>
          <input
            id="addr-mobile"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            enterKeyHint="next"
            placeholder="10-digit mobile number"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value);
              if (errors.phone) setErrors((p) => ({ ...p, phone: undefined }));
            }}
            className={`w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border rounded-xl text-[#101410] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] tabular-nums ${
              errors.phone
                ? 'border-red-400 focus:border-red-500'
                : 'border-[#EAE5D9] dark:border-[#454C56] focus:border-[#3a6b35] dark:focus:border-[#6DD184]'
            }`}
          />
          {errors.phone && (
            <p className="mt-1 text-[11px] font-medium text-red-600 dark:text-red-400">
              {errors.phone}
            </p>
          )}
        </div>
      </div>

      {/* House & PIN */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="sm:col-span-2">
          <label
            htmlFor="addr-house"
            className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
          >
            House / Flat / Building *
          </label>
          <input
            ref={houseRef}
            id="addr-house"
            type="text"
            autoComplete="address-line1"
            enterKeyHint="next"
            placeholder="Flat no., floor, building name"
            value={houseBuilding}
            onChange={(e) => {
              setHouseBuilding(e.target.value);
              if (errors.houseBuilding)
                setErrors((p) => ({ ...p, houseBuilding: undefined }));
            }}
            className={`w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border rounded-xl text-[#101410] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] ${
              errors.houseBuilding
                ? 'border-red-400 focus:border-red-500'
                : 'border-[#EAE5D9] dark:border-[#454C56] focus:border-[#3a6b35] dark:focus:border-[#6DD184]'
            }`}
          />
          {errors.houseBuilding && (
            <p className="mt-1 text-[11px] font-medium text-red-600 dark:text-red-400">
              {errors.houseBuilding}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="addr-pincode"
            className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
          >
            6-digit PIN Code *
          </label>
          <input
            id="addr-pincode"
            type="text"
            inputMode="numeric"
            autoComplete="postal-code"
            enterKeyHint="next"
            maxLength={6}
            placeholder="e.g. 110016"
            value={pincode}
            onChange={(e) => {
              setPincode(e.target.value.replace(/\D/g, '').slice(0, 6));
              if (errors.pincode) setErrors((p) => ({ ...p, pincode: undefined }));
            }}
            className={`w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border rounded-xl text-[#101410] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] tabular-nums ${
              errors.pincode
                ? 'border-red-400 focus:border-red-500'
                : 'border-[#EAE5D9] dark:border-[#454C56] focus:border-[#3a6b35] dark:focus:border-[#6DD184]'
            }`}
          />
          {errors.pincode && (
            <p className="mt-1 text-[11px] font-medium text-red-600 dark:text-red-400">
              {errors.pincode}
            </p>
          )}
        </div>
      </div>

      {/* Street & Landmark */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <label
            htmlFor="addr-street"
            className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
          >
            Street / Area / Locality *
          </label>
          <input
            id="addr-street"
            type="text"
            autoComplete="address-line2"
            enterKeyHint="next"
            placeholder="Road, sector, colony, locality"
            value={streetArea}
            onChange={(e) => {
              setStreetArea(e.target.value);
              if (errors.streetArea)
                setErrors((p) => ({ ...p, streetArea: undefined }));
            }}
            className={`w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border rounded-xl text-[#101410] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] ${
              errors.streetArea
                ? 'border-red-400 focus:border-red-500'
                : 'border-[#EAE5D9] dark:border-[#454C56] focus:border-[#3a6b35] dark:focus:border-[#6DD184]'
            }`}
          />
          {errors.streetArea && (
            <p className="mt-1 text-[11px] font-medium text-red-600 dark:text-red-400">
              {errors.streetArea}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="addr-landmark"
            className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
          >
            Landmark <span className="text-neutral-400 dark:text-[#9AA3AD] font-normal">(optional)</span>
          </label>
          <input
            id="addr-landmark"
            type="text"
            placeholder="Near park, metro gate, school"
            value={landmark}
            onChange={(e) => setLandmark(e.target.value)}
            className="w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border border-[#EAE5D9] dark:border-[#454C56] rounded-xl text-[#101410] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
          />
        </div>
      </div>

      {/* City & State */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <label
            htmlFor="addr-city"
            className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
          >
            City *
          </label>
          <input
            id="addr-city"
            type="text"
            autoComplete="address-level2"
            enterKeyHint="next"
            placeholder="e.g. New Delhi"
            value={city}
            onChange={(e) => {
              setCity(e.target.value);
              if (errors.city) setErrors((p) => ({ ...p, city: undefined }));
            }}
            className={`w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border rounded-xl text-[#101410] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] ${
              errors.city
                ? 'border-red-400 focus:border-red-500'
                : 'border-[#EAE5D9] dark:border-[#454C56] focus:border-[#3a6b35] dark:focus:border-[#6DD184]'
            }`}
          />
          {errors.city && (
            <p className="mt-1 text-[11px] font-medium text-red-600 dark:text-red-400">
              {errors.city}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="addr-state"
            className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-1"
          >
            State *
          </label>
          <input
            id="addr-state"
            type="text"
            autoComplete="address-level1"
            enterKeyHint="done"
            placeholder="e.g. Delhi"
            value={stateName}
            onChange={(e) => {
              setStateName(e.target.value);
              if (errors.state) setErrors((p) => ({ ...p, state: undefined }));
            }}
            className={`w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] dark:bg-[#1F2327] border rounded-xl text-[#101410] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] ${
              errors.state
                ? 'border-red-400 focus:border-red-500'
                : 'border-[#EAE5D9] dark:border-[#454C56] focus:border-[#3a6b35] dark:focus:border-[#6DD184]'
            }`}
          />
          {errors.state && (
            <p className="mt-1 text-[11px] font-medium text-red-600 dark:text-red-400">
              {errors.state}
            </p>
          )}
        </div>
      </div>

      {/* Address Type */}
      <div>
        <span className="block text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] mb-2">
          Address Type
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {ADDRESS_TYPES.map((type) => {
            const active = label === type.id;
            return (
              <button
                key={type.id}
                type="button"
                onClick={() => setLabel(type.id)}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white border-[#1D3F1E] dark:border-[#6DD184]'
                    : 'bg-[#FBF9F4] dark:bg-[#1F2327] text-neutral-700 dark:text-[#E2E6EA] border-[#EAE5D9] dark:border-[#454C56] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
                }`}
              >
                {type.icon}
                <span>{type.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="pt-1 flex flex-wrap items-center justify-end gap-3">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2.5 rounded-xl border border-[#EAE5D9] dark:border-[#454C56] text-xs sm:text-sm font-semibold text-neutral-700 dark:text-[#E2E6EA] hover:bg-[#F6F3EA] dark:hover:bg-[#343A42] transition-colors cursor-pointer"
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          className="w-full sm:w-auto px-6 py-3 rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] text-white text-sm font-semibold transition-colors shadow-xs cursor-pointer"
        >
          {submitLabel}
        </button>
      </div>
    </form>
  );
};
