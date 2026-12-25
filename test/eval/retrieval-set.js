// Labelled questions for schema retrieval. Each inner list is one need, met by any object in it.
// The questions and labels were written before the first measurement. Knowledge notes and ranking weights were not
// adjusted to them. Only the relevance floor was placed between the related and unrelated groups.
const sales = ['dw.FactSales','oltp.Sales'];
const customer = ['dw.DimCustomer','oltp.Customers'];
const product = ['dw.DimProduct','oltp.Products'];
const ticket = ['dw.FactServiceTickets','oltp.Service_Tickets'];
const health = ['dw.FactHealthMetrics','oltp.HealthMetrics','oltp.UserHealthSummary'];
const device = ['dw.FactDevices','oltp.Devices'];
const coaching = ['dw.FactCoachAssignment','oltp.Coach_Customer'];
const coach = ['dw.DimCoach','oltp.Coaches'];
const place = ['dw.DimLocation','oltp.GeoLocation'];

export const related = [
  ['Which customers generated the highest net sales?',[sales,customer]],
  ['Who are our biggest spenders?',[sales,customer]],
  ['How much revenue did each product category bring in?',[['dw.CategoryMonth',...sales],['dw.CategoryMonth',...product]]],
  ['How many units of each product were sold?',[sales,product]],
  ['Show turnover month by month',[['dw.SalesMonth','dw.CategoryMonth',...sales]]],
  ['How long does it take to fix a customer problem?',[['dw.TicketMonth',...ticket]]],
  ['Which support requests are still open?',[ticket]],
  ['Average steps per customer in February 2025',[health,customer]],
  ['Which coaches are currently working with customers?',[coaching,coach]],
  ['Which gadgets have the longest battery life?',[['dw.DimDevice','oltp.Devices']]],
  ['Where do our customers live?',[customer,place]],
  ['When was the warehouse last loaded?',[['etl.LoadRun']]],
  ['What discount did people get on accessories?',[sales,product]],
  ['Sum of total_amount in FactSales',[['dw.FactSales']]],
  ['Rank buyers by the money they brought in',[sales,customer]],
  ['Which sales channel earns the most?',[sales]],
  ['What did customer U002 buy?',[sales,product]],
  ['Best performing items in January',[['dw.CategoryMonth',...sales],['dw.CategoryMonth',...product]]],
  ['How many complaints were filed each month?',[['dw.TicketMonth',...ticket]]],
  ['Average days to close a ticket',[['dw.TicketMonth',...ticket]]],
  ['Which clients never raised a support ticket?',[ticket,customer]],
  ['Who sleeps the least?',[health]],
  ['How stressed are people on the Premium plan?',[health,customer]],
  ['Which trainer has the most clients?',[coaching,coach]],
  ['List retired wearables and their owners',[device]],
  ['Income by city',[sales,place]],
  ['Did the last ETL run succeed?',[['etl.LoadRun']]],
  ['Which payment methods are used most often?',[sales]],
  ['Show rows from oltp.Service_Tickets',[['oltp.Service_Tickets']]],
  ['Which steps readings were corrected afterwards?',[['oltp.HealthMetricsAudit']]],
];

export const unrelated = ['What is the weather in Paris tomorrow?','Write a poem about the sea','Who won the football world cup?',
  'Translate good morning into French'];

export const coverage = (needs,names) => needs.filter(any => any.some(name => names.includes(name))).length / needs.length;
