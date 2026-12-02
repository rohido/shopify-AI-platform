/**
 * GraphQL Admin documents, validated against API 2026-10 with Shopify's schema validator
 * (P3-01). Bulk documents are anonymous selection sets; `rootArgs` adds an optional search filter to
 * the filtered connection (incremental sync). Every bulk query stays within Shopify's limits: at most five
 * connections, nested at most two levels.
 */

/** Connection arguments: `updated_at` filter for incremental syncs. */
function rootArgs(updatedSince?: string): string {
  return updatedSince ? `(query: ${JSON.stringify(`updated_at:>'${updatedSince}'`)})` : '';
}

const withArgs = (document: string, updatedSince?: string): string =>
  document.replace('__ARGS__', rootArgs(updatedSince));

export const SHOP_INFO_QUERY = `query ShopInfo {
  shop {
    id
    name
    myshopifyDomain
    primaryDomain {
      host
      url
    }
    currencyCode
    ianaTimezone
    plan {
      publicDisplayName
      partnerDevelopment
      shopifyPlus
    }
  }
  currentAppInstallation {
    accessScopes {
      handle
    }
  }
}`;

export const LOCATIONS_QUERY = `query Locations($cursor: String) {
  locations(first: 100, after: $cursor, includeInactive: true) {
    pageInfo {
      hasNextPage
      endCursor
    }
    nodes {
      id
      name
      isActive
      fulfillsOnlineOrders
      address {
        countryCode
        city
      }
    }
  }
}`;

/** Online-store navigation (P8-01); menus nest up to three levels. Needs `read_online_store_navigation`. */
export const MENUS_QUERY = `query Menus($cursor: String) {
  menus(first: 50, after: $cursor) {
    pageInfo {
      hasNextPage
      endCursor
    }
    nodes {
      id
      handle
      title
      isDefault
      items {
        id
        title
        type
        url
        resourceId
        items {
          id
          title
          type
          url
          resourceId
          items {
            id
            title
            type
            url
            resourceId
          }
        }
      }
    }
  }
}`;

export const RUN_BULK_QUERY_MUTATION = `mutation RunBulkQuery($query: String!, $groupObjects: Boolean!) {
  bulkOperationRunQuery(query: $query, groupObjects: $groupObjects) {
    bulkOperation {
      id
      status
    }
    userErrors {
      field
      message
      code
    }
  }
}`;

export const BULK_OPERATION_QUERY = `query BulkOperationStatus($id: ID!) {
  bulkOperation(id: $id) {
    id
    status
    errorCode
    objectCount
    rootObjectCount
    url
    partialDataUrl
  }
}`;

export const WEBHOOK_SUBSCRIPTIONS_QUERY = `query WebhookSubscriptions($cursor: String) {
  webhookSubscriptions(first: 100, after: $cursor) {
    pageInfo {
      hasNextPage
      endCursor
    }
    nodes {
      id
      topic
      uri
    }
  }
}`;

export const CREATE_WEBHOOK_MUTATION = `mutation SubscribeWebhook($topic: WebhookSubscriptionTopic!, $uri: String!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, format: JSON }) {
    webhookSubscription {
      id
      topic
    }
    userErrors {
      field
      message
    }
  }
}`;

const PRODUCTS_BULK = `{
  products__ARGS__ {
    edges {
      node {
        id
        title
        handle
        descriptionHtml
        vendor
        productType
        status
        tags
        createdAt
        updatedAt
        publishedAt
        onlineStoreUrl
        totalInventory
        tracksInventory
        hasOnlyDefaultVariant
        templateSuffix
        category {
          id
          fullName
        }
        seo {
          title
          description
        }
        featuredMedia {
          id
        }
        variants {
          edges {
            node {
              id
              title
              sku
              barcode
              price
              compareAtPrice
              taxable
              inventoryPolicy
              inventoryQuantity
              position
              selectedOptions {
                name
                value
              }
              inventoryItem {
                id
                tracked
                requiresShipping
              }
            }
          }
        }
        media {
          edges {
            node {
              id
              mediaContentType
              alt
              status
              ... on MediaImage {
                image {
                  url
                  width
                  height
                }
              }
            }
          }
        }
        metafields {
          edges {
            node {
              id
              namespace
              key
              type
              value
            }
          }
        }
        resourcePublicationsV2 {
          edges {
            node {
              isPublished
              publishDate
              publication {
                id
                catalog {
                  title
                }
              }
            }
          }
        }
      }
    }
  }
}`;

// Incremental syncs filter the *levels*: a quantity change updates the inventory level, while the
// item's own `updatedAt` isn't guaranteed to move. Items without changed levels export childless.
const INVENTORY_BULK = `{
  inventoryItems {
    edges {
      node {
        id
        sku
        tracked
        inventoryLevels__ARGS__ {
          edges {
            node {
              id
              location {
                id
              }
              quantities(names: ["available", "on_hand", "committed", "incoming"]) {
                name
                quantity
              }
            }
          }
        }
      }
    }
  }
}`;

const COLLECTIONS_BULK = `{
  collections__ARGS__ {
    edges {
      node {
        id
        title
        handle
        descriptionHtml
        updatedAt
        sortOrder
        templateSuffix
        image {
          url
          altText
          width
          height
        }
        seo {
          title
          description
        }
        ruleSet {
          appliedDisjunctively
          rules {
            column
            relation
            condition
          }
        }
        products {
          edges {
            node {
              id
            }
          }
        }
        resourcePublicationsV2 {
          edges {
            node {
              isPublished
              publishDate
              publication {
                id
                catalog {
                  title
                }
              }
            }
          }
        }
      }
    }
  }
}`;

const BLOGS_BULK = `{
  blogs__ARGS__ {
    edges {
      node {
        id
        title
        handle
        articles {
          edges {
            node {
              id
              title
              handle
              body
              summary
              author {
                name
              }
              isPublished
              publishedAt
              updatedAt
              tags
              image {
                url
                altText
                width
                height
              }
              seoTitle: metafield(namespace: "global", key: "title_tag") {
                value
              }
              seoDescription: metafield(namespace: "global", key: "description_tag") {
                value
              }
            }
          }
        }
      }
    }
  }
}`;

const PAGES_BULK = `{
  pages__ARGS__ {
    edges {
      node {
        id
        title
        handle
        body
        bodySummary
        isPublished
        publishedAt
        updatedAt
        templateSuffix
      }
    }
  }
}`;

export const productsBulkQuery = (updatedSince?: string) => withArgs(PRODUCTS_BULK, updatedSince);
export const inventoryBulkQuery = (updatedSince?: string) => withArgs(INVENTORY_BULK, updatedSince);
export const collectionsBulkQuery = (updatedSince?: string) =>
  withArgs(COLLECTIONS_BULK, updatedSince);
export const blogsBulkQuery = () => withArgs(BLOGS_BULK);
export const pagesBulkQuery = () => withArgs(PAGES_BULK);
