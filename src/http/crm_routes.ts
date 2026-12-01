import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LeadsPipelineEngine, LeadStage } from '../engine/crm/leads_pipeline.ts';
import type { ProposalsBillingEngine, ProposalStatus } from '../engine/crm/proposals_billing.ts';
import type { TaskStatus, TicketStatus, TicketsTasksEngine } from '../engine/crm/tickets_tasks.ts';

export interface CrmContext {
  leads: LeadsPipelineEngine;
  proposals: ProposalsBillingEngine;
  ticketsTasks: TicketsTasksEngine;
}

type ReadJsonBodyFn = (req: IncomingMessage) => Promise<Record<string, unknown>>;
type SendJsonFn = (res: ServerResponse, statusCode: number, payload: unknown) => void;

export async function handleCrmRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
  url: URL,
  crm: CrmContext,
  readJsonBody: ReadJsonBodyFn,
  sendJson: SendJsonFn,
): Promise<boolean> {
  if (!pathname.startsWith('/api/crm/')) {
    return false;
  }

  // Summary
  if (pathname === '/api/crm/summary' && method === 'GET') {
    sendJson(res, 200, {
      pipeline: crm.leads.getPipelineSummary(),
      serviceBoard: crm.ticketsTasks.getSummary(),
    });
    return true;
  }

  // Leads CSV Export
  if (pathname === '/api/crm/leads/export.csv' && method === 'GET') {
    const csv = crm.leads.exportLeadsCsv({
      stage: url.searchParams.get('stage') ?? undefined,
      leadType: url.searchParams.get('leadType') ?? undefined,
      search: url.searchParams.get('search') ?? undefined,
    });
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="staygrid-crm-leads.csv"',
    });
    res.end(csv);
    return true;
  }

  // Leads collection
  if (pathname === '/api/crm/leads' && method === 'GET') {
    const leads = crm.leads.listLeads({
      stage: url.searchParams.get('stage') ?? undefined,
      leadType: url.searchParams.get('leadType') ?? undefined,
      search: url.searchParams.get('search') ?? undefined,
    });
    sendJson(res, 200, { leads });
    return true;
  }

  if (pathname === '/api/crm/leads' && method === 'POST') {
    const body = await readJsonBody(req);
    const lead = crm.leads.createLead(body as unknown as Parameters<LeadsPipelineEngine['createLead']>[0]);
    sendJson(res, 201, { lead });
    return true;
  }

  const leadMatch = pathname.match(/^\/api\/crm\/leads\/([^/]+)$/);
  if (leadMatch) {
    const leadId = decodeURIComponent(leadMatch[1]!);
    if (method === 'GET') {
      const lead = crm.leads.getLead(leadId);
      if (!lead) {
        sendJson(res, 404, { error: 'Lead not found' });
        return true;
      }
      sendJson(res, 200, { lead, activities: crm.leads.listActivities(leadId) });
      return true;
    }
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const lead = crm.leads.updateLead(leadId, body as unknown as Parameters<LeadsPipelineEngine['updateLead']>[1]);
      sendJson(res, 200, { lead });
      return true;
    }
    if (method === 'DELETE') {
      const deleted = crm.leads.deleteLead(leadId);
      sendJson(res, deleted ? 200 : 404, deleted ? { deleted: true } : { error: 'Lead not found' });
      return true;
    }
  }

  const leadActMatch = pathname.match(/^\/api\/crm\/leads\/([^/]+)\/activities$/);
  if (leadActMatch) {
    const leadId = decodeURIComponent(leadActMatch[1]!);
    if (method === 'GET') {
      sendJson(res, 200, { activities: crm.leads.listActivities(leadId) });
      return true;
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const activity = crm.leads.logActivity({
        ...(body as unknown as Omit<Parameters<LeadsPipelineEngine['logActivity']>[0], 'leadId'>),
        leadId,
      });
      sendJson(res, 201, { activity });
      return true;
    }
  }

  const actCompleteMatch = pathname.match(/^\/api\/crm\/activities\/([^/]+)\/complete$/);
  if (actCompleteMatch && method === 'POST') {
    const activity = crm.leads.completeActivity(decodeURIComponent(actCompleteMatch[1]!));
    sendJson(res, 200, { activity });
    return true;
  }

  // Proposals
  if (pathname === '/api/crm/proposals' && method === 'GET') {
    const proposals = crm.proposals.listProposals({
      status: url.searchParams.get('status') ?? undefined,
    });
    sendJson(res, 200, { proposals });
    return true;
  }

  if (pathname === '/api/crm/proposals' && method === 'POST') {
    const body = await readJsonBody(req);
    const proposal = crm.proposals.createProposal(body as unknown as Parameters<ProposalsBillingEngine['createProposal']>[0]);
    sendJson(res, 201, { proposal });
    return true;
  }

  const propMatch = pathname.match(/^\/api\/crm\/proposals\/([^/]+)$/);
  if (propMatch && method === 'GET') {
    const proposal = crm.proposals.getProposal(decodeURIComponent(propMatch[1]!));
    if (!proposal) {
      sendJson(res, 404, { error: 'Proposal not found' });
      return true;
    }
    sendJson(res, 200, { proposal });
    return true;
  }

  const propItemsMatch = pathname.match(/^\/api\/crm\/proposals\/([^/]+)\/items$/);
  if (propItemsMatch && method === 'POST') {
    const body = await readJsonBody(req);
    const proposal = crm.proposals.addProposalItem(
      decodeURIComponent(propItemsMatch[1]!),
      body as unknown as Parameters<ProposalsBillingEngine['addProposalItem']>[1],
    );
    sendJson(res, 200, { proposal });
    return true;
  }

  const propStatusMatch = pathname.match(/^\/api\/crm\/proposals\/([^/]+)\/status$/);
  if (propStatusMatch && method === 'PATCH') {
    const body = await readJsonBody(req);
    const proposal = crm.proposals.updateProposalStatus(
      decodeURIComponent(propStatusMatch[1]!),
      String(body.status) as ProposalStatus,
    );
    sendJson(res, 200, { proposal });
    return true;
  }

  const propConvertMatch = pathname.match(/^\/api\/crm\/proposals\/([^/]+)\/convert$/);
  if (propConvertMatch && method === 'POST') {
    const result = crm.proposals.convertProposalToBookingAndInvoice(decodeURIComponent(propConvertMatch[1]!));
    sendJson(res, 200, result);
    return true;
  }

  // Invoices
  if (pathname === '/api/crm/invoices' && method === 'GET') {
    const invoices = crm.proposals.listInvoices({
      status: url.searchParams.get('status') ?? undefined,
    });
    sendJson(res, 200, { invoices });
    return true;
  }

  const invPayMatch = pathname.match(/^\/api\/crm\/invoices\/([^/]+)\/payment$/);
  if (invPayMatch && method === 'POST') {
    const body = await readJsonBody(req);
    const invoice = crm.proposals.recordInvoicePayment(
      decodeURIComponent(invPayMatch[1]!),
      Number(body.amountMinor ?? 0),
    );
    sendJson(res, 200, { invoice });
    return true;
  }

  // Guest Tickets
  if (pathname === '/api/crm/tickets' && method === 'GET') {
    const tickets = crm.ticketsTasks.listTickets({
      status: url.searchParams.get('status') ?? undefined,
      category: url.searchParams.get('category') ?? undefined,
    });
    sendJson(res, 200, { tickets });
    return true;
  }

  if (pathname === '/api/crm/tickets' && method === 'POST') {
    const body = await readJsonBody(req);
    const ticket = crm.ticketsTasks.createTicket(body as unknown as Parameters<TicketsTasksEngine['createTicket']>[0]);
    sendJson(res, 201, { ticket });
    return true;
  }

  const tktStatusMatch = pathname.match(/^\/api\/crm\/tickets\/([^/]+)\/status$/);
  if (tktStatusMatch && method === 'PATCH') {
    const body = await readJsonBody(req);
    const ticket = crm.ticketsTasks.updateTicketStatus(
      decodeURIComponent(tktStatusMatch[1]!),
      String(body.status) as TicketStatus,
      String(body.resolutionNotes ?? ''),
    );
    sendJson(res, 200, { ticket });
    return true;
  }

  // Staff Tasks
  if (pathname === '/api/crm/tasks' && method === 'GET') {
    const tasks = crm.ticketsTasks.listTasks({
      status: url.searchParams.get('status') ?? undefined,
      department: url.searchParams.get('department') ?? undefined,
    });
    sendJson(res, 200, { tasks });
    return true;
  }

  if (pathname === '/api/crm/tasks' && method === 'POST') {
    const body = await readJsonBody(req);
    const task = crm.ticketsTasks.createTask(body as unknown as Parameters<TicketsTasksEngine['createTask']>[0]);
    sendJson(res, 201, { task });
    return true;
  }

  const tskStatusMatch = pathname.match(/^\/api\/crm\/tasks\/([^/]+)\/status$/);
  if (tskStatusMatch && method === 'PATCH') {
    const body = await readJsonBody(req);
    const task = crm.ticketsTasks.updateTaskStatus(
      decodeURIComponent(tskStatusMatch[1]!),
      String(body.status) as TaskStatus,
    );
    sendJson(res, 200, { task });
    return true;
  }

  sendJson(res, 404, { error: `CRM route not found: ${method} ${pathname}` });
  return true;
}
