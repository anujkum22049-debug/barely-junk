import { calculateProductReviewSummary } from '../../../shared/reviewLogic.ts';
import type {
  ProductRatingSnapshot,
  ProductReviewSummary,
} from '../../../shared/types.ts';
import type { MongoCollections } from '../db/collections.ts';
import { getCols } from '../db/mongodb.ts';
import { serializeReview } from './serializers.ts';

export async function computeLiveProductRatingSummary(
  productId: string,
  colsOverride?: Pick<MongoCollections, 'reviews' | 'users'>
): Promise<{
  summary: ProductReviewSummary;
  productRating: ProductRatingSnapshot;
}> {
  const cols = colsOverride ?? (await getCols());
  const approvedReviews = await cols.reviews
    .find({ productId, status: 'Approved' }, { projection: { _id: 0 } })
    .sort({ createdAt: -1 })
    .toArray();

  const userIds = Array.from(new Set(approvedReviews.map((r) => r.userId)));
  const userRows =
    userIds.length > 0
      ? await cols.users
          .find({ id: { $in: userIds } }, { projection: { _id: 0, id: 1, name: 1 } })
          .toArray()
      : [];
  const nameByUserId = new Map(userRows.map((u) => [u.id, u.name]));

  const publicReviews = approvedReviews
    .filter((review) => nameByUserId.has(review.userId))
    .map((review) =>
      serializeReview(
        review,
        { name: nameByUserId.get(review.userId) ?? 'Verified Customer' },
        { includePrivateFields: false }
      )
    );

  const summary = calculateProductReviewSummary(productId, publicReviews);
  return {
    summary,
    productRating: {
      productId,
      averageRating: summary.averageRating,
      reviewCount: summary.totalReviews,
    },
  };
}
