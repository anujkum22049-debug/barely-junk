import React, { useState } from 'react';
import { Check, MapPin, Pencil, Phone, Plus, Trash2 } from 'lucide-react';
import { AddressForm } from '../components/AddressForm';
import { useStore } from '../context/StoreContext';
import { Address } from '../types';
import { formatFullAddress } from '../utils/address';

export const AddressesPage: React.FC = () => {
  const {
    user,
    addresses,
    addAddress,
    updateAddress,
    deleteAddress,
    setDefaultAddress,
    showToast,
  } = useStore();

  const [formMode, setFormMode] = useState<'none' | 'add' | 'edit'>('none');
  const [editingAddress, setEditingAddress] = useState<Address | null>(null);
  const [formKey, setFormKey] = useState(0);

  const openAddForm = () => {
    if (formMode === 'add') {
      setFormMode('none');
      return;
    }
    setEditingAddress(null);
    setFormMode('add');
    setFormKey((k) => k + 1);
  };

  const openEditForm = (addr: Address) => {
    setEditingAddress(addr);
    setFormMode('edit');
    setFormKey((k) => k + 1);
  };

  const handleSave = async (values: Omit<Address, 'id'>) => {
    try {
      if (formMode === 'edit' && editingAddress) {
        await updateAddress({
          ...editingAddress,
          ...values,
        });
      } else {
        await addAddress({
          ...values,
          isDefault: addresses.length === 0,
        });
      }
      setFormMode('none');
      setEditingAddress(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save address.');
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
            My Addresses
          </h1>
          <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
            Manage your saved delivery addresses for faster checkout.
          </p>
        </div>

        <button
          type="button"
          onClick={openAddForm}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>{formMode === 'add' ? 'Cancel' : 'Add New Address'}</span>
        </button>
      </div>

      {formMode !== 'none' && (
        <div className="mb-6">
          <AddressForm
            key={formKey}
            title={formMode === 'edit' ? 'Edit Delivery Address' : 'Add Delivery Address'}
            initialValues={editingAddress ?? undefined}
            defaultName={user.name}
            defaultPhone={user.phone}
            submitLabel={formMode === 'edit' ? 'Update Address' : 'Save Address'}
            onSubmit={handleSave}
            onCancel={() => {
              setFormMode('none');
              setEditingAddress(null);
            }}
          />
        </div>
      )}

      {addresses.length === 0 && formMode === 'none' ? (
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-10 text-center space-y-3">
          <MapPin className="w-9 h-9 text-neutral-400 dark:text-[#8E97A1] mx-auto" />
          <p className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
            No saved addresses yet
          </p>
          <p className="text-sm text-neutral-600 dark:text-[#B8C0C8] max-w-sm mx-auto">
            Add your home or work delivery address now, or add it during checkout.
          </p>
          <button
            type="button"
            onClick={openAddForm}
            className="mt-2 inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Address</span>
          </button>
        </div>
      ) : (
        <div className="space-y-3.5">
          {addresses.map((addr) => (
            <article
              key={addr.id}
              className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                    {addr.fullName}
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-[#F6F3EA] dark:bg-[#343A42] border border-[#EAE5D9] dark:border-[#454C56] text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA]">
                    {addr.label}
                  </span>
                  {addr.isDefault && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F]">
                      <Check className="w-3.5 h-3.5" /> Default
                    </span>
                  )}
                </div>

                <p className="text-sm text-neutral-700 dark:text-[#E2E6EA] mt-1.5 leading-relaxed break-words">
                  {formatFullAddress(addr)}
                </p>

                <p className="text-xs text-neutral-500 dark:text-[#B8C0C8] mt-1.5 inline-flex items-center gap-1.5 tabular-nums">
                  <Phone className="w-3.5 h-3.5 text-[#3a6b35] dark:text-[#6DD184] shrink-0" />
                  <span>{addr.phone}</span>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {!addr.isDefault && (
                  <button
                    type="button"
                    onClick={() => {
                      void setDefaultAddress(addr.id).catch((err) =>
                        showToast(
                          err instanceof Error
                            ? err.message
                            : 'Unable to set default address.'
                        )
                      );
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#454C56] text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] hover:border-[#3a6b35] dark:hover:border-[#6DD184] hover:text-[#1D3F1E] dark:hover:text-[#8FE09F] transition-colors cursor-pointer"
                  >
                    Set Default
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => openEditForm(addr)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#454C56] text-xs font-semibold text-neutral-700 dark:text-[#E2E6EA] hover:border-[#3a6b35] dark:hover:border-[#6DD184] hover:text-[#3a6b35] dark:hover:text-[#8FE09F] transition-colors cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Edit</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (formMode === 'edit' && editingAddress?.id === addr.id) {
                      setFormMode('none');
                      setEditingAddress(null);
                    }
                    void deleteAddress(addr.id).catch((err) =>
                      showToast(
                        err instanceof Error ? err.message : 'Unable to delete address.'
                      )
                    );
                  }}
                  aria-label="Delete address"
                  className="p-2 rounded-lg text-neutral-400 dark:text-[#9AA3AD] hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};
