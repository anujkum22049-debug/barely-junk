import React, { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { HERO_CANISTER_IMAGES } from '../data/products';
import { EASE_OUT_EXPO } from './MotionPrimitives';
import { BlurText } from './reactbits/BlurText';
import { Card } from './ui/card';

export interface HomeCategoryItem {
  id: string;
  name: string;
  tagline: string;
  image: string;
}

export const HOME_CATEGORIES: HomeCategoryItem[] = [
  {
    id: 'makhana',
    name: 'Makhana',
    tagline:
      'Explore our range of roasted fox nuts in different flavours, from classic salted to bold and tangy seasonings.',
    image: HERO_CANISTER_IMAGES.makhana,
  },
  {
    id: 'chips',
    name: 'Chips',
    tagline:
      'Crispy potato chips with a variety of flavours, from simple classics to bold, spicy bites.',
    image: HERO_CANISTER_IMAGES.chips,
  },
  {
    id: 'nuts',
    name: 'Nuts',
    tagline:
      'Discover a selection of roasted nuts, including almonds, cashews and more nutty favourites.',
    image: HERO_CANISTER_IMAGES.nuts,
  },
  {
    id: 'popcorns',
    name: 'Popcorns',
    tagline:
      'Air-popped golden kernels tossed in Himalayan salt, light butter, and clean flavour seasonings.',
    image: HERO_CANISTER_IMAGES.popcorns,
  },
  {
    id: 'cookies',
    name: 'Cookies',
    tagline:
      'Explore our range of baked cookies, with oatmeal, chocolate chips and more delightful combinations.',
    image: HERO_CANISTER_IMAGES.cookies,
  },
  {
    id: 'namkeen',
    name: 'Namkeen',
    tagline:
      'Crunchy roasted chickpea sev, peanuts, and spiced lentil mixtures for bold everyday snacking.',
    image: HERO_CANISTER_IMAGES.namkeen,
  },
];

interface HomeCategoryShowcaseProps {
  onSelectCategory: () => void;
}

const CategoryImage: React.FC<{ item: HomeCategoryItem }> = ({ item }) => {
  const [failed, setFailed] = useState(false);

  if (failed || !item.image) {
    return (
      <div className="w-full h-full bg-gradient-to-br from-[#DAE7C7] to-[#BBD0A1] dark:from-[#30353C] dark:to-[#284232] flex items-center justify-center p-4 text-center">
        <span className="font-display text-base font-bold text-[#08482D] dark:text-[#8FE09F]">
          {item.name}
        </span>
      </div>
    );
  }

  return (
    <img
      src={item.image}
      alt={`Barely Junk ${item.name} category canister`}
      width={540}
      height={723}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-full h-full object-cover object-center transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.04]"
    />
  );
};

export const HomeCategoryShowcase: React.FC<HomeCategoryShowcaseProps> = ({
  onSelectCategory,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());

  return (
    <section
      aria-labelledby="home-categories-heading"
      className="bg-transparent border-t border-[#DCE6CF]/80 dark:border-[#353A41] pt-5 pb-14 sm:pt-14 sm:pb-20"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Clean Editorial Header with Unboxed Metadata */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-7 sm:mb-9">
          <div>
            <h2
              id="home-categories-heading"
              className="font-display font-extrabold text-[#101410] dark:text-[#F4F6F4] tracking-[-0.03em] text-[clamp(1.65rem,4vw,2.35rem)] leading-[1.08] text-balance"
            >
              <BlurText text="What We Sell" baseDelay={0} delayStep={0.05} />
            </h2>
          </div>

          <button
            type="button"
            onClick={onSelectCategory}
            className="self-start sm:self-auto inline-flex items-center gap-1.5 text-sm font-display font-semibold text-[#08482D] dark:text-[#8FE09F] hover:text-[#063822] dark:hover:text-[#A8EBB6] hover:underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0 py-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] rounded-md"
          >
            <span>Explore All Categories</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>

        {/* Uniform 3-Column Desktop / 2-Column Mobile Major Category Grid (Browse Only, No Add-to-Cart) */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4 sm:gap-6 lg:gap-7">
          {HOME_CATEGORIES.map((category, index) => (
            <motion.button
              key={category.id}
              type="button"
              onClick={onSelectCategory}
              initial={prefersReducedMotion ? false : { opacity: 0, y: 12 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.12 }}
              transition={{
                duration: 0.35,
                delay: Math.min(index * 0.04, 0.2),
                ease: EASE_OUT_EXPO,
              }}
              aria-label={`Browse ${category.name} on Categories page`}
              className="group text-left h-full rounded-[20px] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184]"
            >
              <Card className="h-full flex flex-col overflow-hidden rounded-[20px] border-[#D6E1C8] dark:border-white/[0.08] bg-white dark:bg-[#262A2F] dark:shadow-[0_12px_30px_-18px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.06)] transition-[transform,box-shadow,border-color] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-y-1 group-hover:border-[#08482D]/40 dark:group-hover:border-[#6DD184]/45 group-hover:shadow-[0_18px_36px_-22px_rgba(8,72,45,0.28)] dark:group-hover:shadow-[0_20px_40px_-20px_rgba(0,0,0,0.75)]">
                <div className="relative aspect-[4/3] w-full bg-[#E4ECDA] dark:bg-[#30353C] overflow-hidden">
                  <CategoryImage item={category} />
                </div>

                <div className="p-3.5 sm:p-5 flex-1 flex flex-col justify-between gap-3">
                  <div>
                    <h3 className="font-display font-bold text-[16px] sm:text-[18px] text-[#101410] dark:text-[#F4F6F4] tracking-tight leading-snug">
                      {category.name}
                    </h3>
                    <p className="mt-1 text-[12px] sm:text-[13.5px] text-[#5E5E61] dark:text-[#B8C0C8] leading-snug">
                      {category.tagline}
                    </p>
                  </div>

                  <div className="pt-2.5 border-t border-[#E6EEDF] dark:border-[#353A41] flex items-center justify-between text-[12px] sm:text-[13px] font-display font-semibold text-[#08482D] dark:text-[#8FE09F]">
                    <span>View category</span>
                    <ArrowRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-1 shrink-0" />
                  </div>
                </div>
              </Card>
            </motion.button>
          ))}
        </div>
      </div>
    </section>
  );
};
