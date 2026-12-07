export const legalOperatorName = null;
export const instagramUrl = 'https://www.instagram.com/pawlaroid.co/';

export const policyGroups = [
  {
    title: 'Customer Care',
    sections: [
      { id: 'customer-care', title: 'Customer Care', file: 'Customer_Care.md' },
      { id: 'shipping-delivery', title: 'Shipping & Delivery', file: 'Shipping_and_Delivery.md' },
      { id: 'returns-refunds', title: 'Returns & Refunds', file: 'Returns_and_Refunds.md' },
      { id: 'size-care-guide', title: 'Size & Care Guide', file: 'Size_and_Care_Guide.md' },
      { id: 'contact-us', title: 'Contact Us', file: 'Contact_Us.md' },
    ],
  },
  {
    title: 'Legal',
    sections: [
      { id: 'terms-and-conditions', title: 'Terms & Conditions', file: 'Terms_and_Conditions.md' },
      { id: 'privacy-policy', title: 'Privacy Policy', file: 'Privacy_Policy.md' },
    ],
  },
];

export const policyUrl = id => `/policies#${id}`;
